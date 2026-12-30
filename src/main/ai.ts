import { app, ipcMain, safeStorage } from 'electron'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { writeJsonAtomic } from './storage'


// The AI "brain", behind one small interface (the adapter pattern). Today it
// speaks the OpenAI chat format, which Groq, OpenAI, OpenRouter and many others
// share. Later adapters (Sign in with ChatGPT, Anthropic) plug in here.
//
// The API key lives ONLY in this process, encrypted with safeStorage. The
// renderer can ask "is there a key?" but can never read it.

export const PROVIDERS = {
  groq: { label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  custom: { label: 'Other (OpenAI-compatible)', baseUrl: '' }
} as const
type ProviderId = keyof typeof PROVIDERS

type Settings = { provider: ProviderId; baseUrl: string; model: string }
const DEFAULTS: Settings = { provider: 'groq', baseUrl: PROVIDERS.groq.baseUrl, model: '' }

const settingsFile = (): string => join(app.getPath('userData'), 'ai-settings.json')
const keyFile = (provider: ProviderId): string =>
  join(app.getPath('userData'), `ai-key-${provider}.bin`)

function loadSettings(): Settings {
  try {
    const s = JSON.parse(readFileSync(settingsFile(), 'utf8')) as Partial<Settings>
    const provider = s.provider && s.provider in PROVIDERS ? s.provider : 'groq'
    return { ...DEFAULTS, ...s, provider }
  } catch {
    return DEFAULTS
  }
}

function readKey(provider: ProviderId): string | null {
  const file = keyFile(provider)
  if (!existsSync(file)) return null
  try {
    return safeStorage.decryptString(readFileSync(file))
  } catch {
    return null
  }
}

async function callApi(
  s: Settings,
  key: string,
  path: string,
  body?: unknown,
  timeoutMs = 90_000
): Promise<unknown> {
  if (!s.baseUrl) throw new Error('Add the API address in the AI settings')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${s.baseUrl.replace(/\/+$/, '')}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://oneroof.app', // OpenRouter likes to know the app
        'X-Title': 'oneroof'
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal
    })
    const text = await res.text()
    let json: unknown = null
    try {
      json = JSON.parse(text)
    } catch {
      // not JSON
    }
    if (!res.ok) {
      if (res.status === 401) throw new Error('Your API key was rejected. Check it in AI settings.')
      if (res.status === 429) {
        const detail = (json as { error?: { message?: string } } | null)?.error?.message ?? ''
        const wait = Number(res.headers.get('retry-after')) || parseWait(detail)
        throw new RateLimitError(detail, wait)
      }
      const msg = (json as { error?: { message?: string } } | null)?.error?.message
      throw new Error(msg ?? `The AI service answered ${res.status}`)
    }
    return json
  } catch (err) {
    if ((err as Error).name === 'AbortError') {
      throw new Error('The AI took too long to answer', { cause: err })
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

class RateLimitError extends Error {
  constructor(
    detail: string,
    public waitSeconds: number
  ) {
    // Keep the provider's own explanation: it says WHICH limit and for how long
    super(
      detail
        ? `Rate limit: ${detail.replace(/\s*Need more tokens\?.*$/s, '')}`
        : 'Rate limit reached. Wait a minute and try again.'
    )
  }
}

// "Please try again in 12.5s" / "in 1m3s" -> seconds
function parseWait(text: string): number {
  const m = /try again in\s+(?:(\d+)m)?\s*([\d.]+)s/i.exec(text)
  return m ? Number(m[1] ?? 0) * 60 + Number(m[2]) : 0
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// Waits and retries once if the provider asks for a short pause
async function callWithRetry(
  s: Settings,
  key: string,
  path: string,
  body: unknown
): Promise<unknown> {
  try {
    return await callApi(s, key, path, body)
  } catch (err) {
    if (err instanceof RateLimitError && err.waitSeconds > 0 && err.waitSeconds <= 30) {
      await sleep(err.waitSeconds * 1000 + 300)
      return callApi(s, key, path, body)
    }
    throw err
  }
}

async function listModels(s: Settings, key: string): Promise<string[]> {
  const res = (await callApi(s, key, '/models', undefined, 20_000)) as {
    data?: Array<{ id: string }>
  }
  return (res.data ?? []).map((m) => m.id).sort()
}

// ───────────── Planning ─────────────

type Tool = { name: string; description: string; inputSchema: Record<string, unknown> }
type ChatMessage = { role: 'user' | 'assistant'; content: string }
type PlanRequest = {
  system: string
  messages: ChatMessage[]
  tools: Tool[]
  takenIds: string[]
}
type PlannedStep = { name: string; input: Record<string, unknown> }

// Drop JSON Schema noise the model doesn't need: fewer tokens per request
function slim(schema: unknown): Record<string, unknown> {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk)
    if (!v || typeof v !== 'object') return v
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v)) {
      if (k === '$schema' || k === 'additionalProperties' || k === 'description') continue
      out[k] = walk(val)
    }
    return out
  }
  return walk(schema) as Record<string, unknown>
}

// Reasoning models (gpt-oss, o-series) can think less for simple jobs like ours:
// faster answers and more room for the actual plan
function reasoningOptions(model: string): Record<string, unknown> {
  return /gpt-oss|(^|\/)o\d/.test(model) ? { reasoning_effort: 'low' } : {}
}

// OpenAI tool names can't contain dots: canvas.addBlock <-> canvas__addBlock
const toWire = (name: string): string => name.replace(/\./g, '__')
const fromWire = (name: string): string => name.replace(/__/g, '.')

type WireMessage = Record<string, unknown>
type Completion = {
  choices?: Array<{
    finish_reason?: string
    message?: {
      content?: string | null
      tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>
    }
  }>
}

// The model plans by "calling" our commands. Nothing runs here: each call is
// answered with "planned", so models that call one tool at a time keep going
// until the whole plan is written. The renderer shows it and runs it later.
async function plan(
  req: PlanRequest
): Promise<{ text: string; steps: PlannedStep[]; rounds: number; finish: string }> {
  const s = loadSettings()
  const key = readKey(s.provider)
  if (!key) throw new Error('Add your API key in AI settings first')
  if (!s.model) throw new Error('Choose a model in AI settings first')

  const tools = req.tools.map((t) => {
    const parameters = slim(t.inputSchema)
    return {
      type: 'function',
      function: { name: toWire(t.name), description: t.description, parameters }
    }
  })

  const taken = new Set(req.takenIds)
  const freshId = (type: string): string => {
    let n = 1
    while (taken.has(`${type}-${n}`)) n++
    taken.add(`${type}-${n}`)
    return `${type}-${n}`
  }

  const messages: WireMessage[] = [{ role: 'system', content: req.system }, ...req.messages]
  const steps: PlannedStep[] = []
  let text = ''
  let rounds = 0
  let finish = ''

  // Some models plan one step per round. Allow enough rounds for a real plan,
  // and nudge them (below) to send the rest in one go.
  const MAX_ROUNDS = 12
  let truncated = false
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = (await callWithRetry(s, key, '/chat/completions', {
      model: s.model,
      messages,
      tools,
      tool_choice: 'auto',
      temperature: 0.2,
      // Reasoning models spend tokens "thinking" before they answer, and that
      // counts toward this limit. Too low and long plans get cut off.
      max_tokens: 2500,
      ...(s.provider !== 'custom' ? { parallel_tool_calls: true } : {}),
      ...reasoningOptions(s.model)
    })) as Completion
    const choice = res.choices?.[0]
    rounds++
    finish = choice?.finish_reason ?? ''
    const msg = choice?.message
    if (!msg) throw new Error('The AI sent an empty answer')
    const calls = msg.tool_calls ?? []
    if (choice?.finish_reason === 'length' && calls.length === 0) {
      throw new Error('The AI ran out of room before finishing its plan. Try a shorter request.')
    }
    if (calls.length === 0) {
      text = msg.content ?? ''
      break
    }
    messages.push({ role: 'assistant', content: msg.content ?? '', tool_calls: calls })
    for (const [i, call] of calls.entries()) {
      let input: Record<string, unknown>
      let result: Record<string, unknown>
      try {
        input = JSON.parse(call.function.arguments || '{}')
        const name = fromWire(call.function.name)
        if (name === 'canvas.addBlock') {
          const type = String(input.type ?? 'block')
          if (typeof input.id !== 'string' || taken.has(input.id)) input.id = freshId(type)
          else taken.add(input.id)
          result = { planned: true, blockId: input.id }
        } else {
          result = { planned: true }
        }
        steps.push({ name, input })
      } catch {
        result = { error: 'Arguments were not valid JSON. Try again.' }
      }
      if (i === calls.length - 1) {
        result.note =
          "Planned, not run. If the plan isn't finished, send ALL the remaining steps in your next reply. If it is finished, reply with a short summary and no tool calls."
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) })
    }
    if (round === MAX_ROUNDS - 1) truncated = true
  }
  if (truncated) finish = 'cut-off'
  return { text: text.trim(), steps, rounds, finish }
}

// ───────────── Short answers ─────────────

// One quick question, one short answer (commit messages and the like).
// Returns null when no AI is set up, so callers can fall back to something simpler.
export async function quickAnswer(
  system: string,
  user: string,
  timeoutMs = 20_000
): Promise<string | null> {
  const s = loadSettings()
  const key = readKey(s.provider)
  if (!key || !s.model) return null
  const res = (await callApi(
    s,
    key,
    '/chat/completions',
    {
      model: s.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      temperature: 0.2,
      // Reasoning models think before they answer, and that counts here too
      max_tokens: 500,
      ...reasoningOptions(s.model)
    },
    timeoutMs
  )) as Completion
  return res.choices?.[0]?.message?.content ?? null
}

// A longer answer for code edits (Point and change). Throws a plain message
// when no AI is set up, so the person knows what to do.
export async function codeAnswer(system: string, user: string): Promise<string> {
  const s = loadSettings()
  const key = readKey(s.provider)
  if (!key) throw new Error('Add an AI key in Settings → AI to let oneroof make changes')
  if (!s.model) throw new Error('Choose a model in Settings → AI first')
  const res = (await callWithRetry(s, key, '/chat/completions', {
    model: s.model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ],
    temperature: 0.1,
    max_tokens: 1800, // edits are short; Groq counts this room toward its 8K-a-minute limit
    ...reasoningOptions(s.model)
  })) as Completion
  const text = res.choices?.[0]?.message?.content ?? ''
  if (!text.trim()) throw new Error('The AI sent an empty answer')
  return text
}

// Speech to text for Point and change ("hold Ctrl+Alt and speak"). Uses
// Whisper on Groq or OpenAI with the person's own key. Returns '' for silence.
const WHISPER: Partial<Record<ProviderId, { url: string; model: string }>> = {
  groq: {
    url: 'https://api.groq.com/openai/v1/audio/transcriptions',
    model: 'whisper-large-v3-turbo'
  },
  openai: { url: 'https://api.openai.com/v1/audio/transcriptions', model: 'whisper-1' }
}

export async function transcribe(audio: Uint8Array, mime: string): Promise<string> {
  const s = loadSettings()
  const whisper = WHISPER[s.provider]
  if (!whisper) throw new Error('Speaking needs a Groq or OpenAI key in Settings → AI')
  const key = readKey(s.provider)
  if (!key) throw new Error('Add an AI key in Settings → AI to speak your changes')
  const ext = /ogg/.test(mime) ? 'ogg' : /mp4|m4a/.test(mime) ? 'm4a' : 'webm'
  const form = new FormData()
  form.append(
    'file',
    new Blob([new Uint8Array(audio)], { type: mime || 'audio/webm' }),
    `speech.${ext}`
  )
  form.append('model', whisper.model)
  form.append('response_format', 'json')
  const res = await fetch(whisper.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    signal: AbortSignal.timeout(30_000)
  })
  const data = (await res.json().catch(() => ({}))) as {
    text?: string
    error?: { message?: string }
  }
  if (!res.ok) throw new Error(data.error?.message ?? `Speech to text failed (${res.status})`)
  const text = (data.text ?? '').trim()
  // Whisper invents these on near-silence
  return /^(thank you\.?|thanks for watching!?|you|\.|bye\.?)$/i.test(text) ? '' : text
}

// ───────────── IPC ─────────────

export function registerAiIpc(): void {
  ipcMain.handle('ai:get-settings', () => {
    const s = loadSettings()
    return {
      ...s,
      hasKey: !!readKey(s.provider),
      providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id, ...p }))
    }
  })

  ipcMain.handle('ai:save-settings', (_e, next: Partial<Settings>) => {
    const s = loadSettings()
    const provider = next.provider && next.provider in PROVIDERS ? next.provider : s.provider
    const baseUrl =
      provider !== 'custom' ? PROVIDERS[provider].baseUrl : String(next.baseUrl ?? s.baseUrl)
    const model = provider !== s.provider && next.model === undefined ? '' : (next.model ?? s.model)
    writeJsonAtomic(settingsFile(), { provider, baseUrl, model: String(model).slice(0, 200) })
  })

  // Checks the key against the provider before saving it
  ipcMain.handle('ai:set-key', async (_e, key: string) => {
    const s = loadSettings()
    const clean = String(key).trim()
    if (!clean) throw new Error('Paste your API key first')
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('This computer cannot store the key securely')
    }
    const models = await listModels(s, clean)
    writeFileSync(keyFile(s.provider), safeStorage.encryptString(clean))
    return models
  })

  ipcMain.handle('ai:clear-key', () => {
    const file = keyFile(loadSettings().provider)
    if (existsSync(file)) unlinkSync(file)
  })

  ipcMain.handle('ai:list-models', async () => {
    const s = loadSettings()
    const key = readKey(s.provider)
    if (!key) return []
    return listModels(s, key)
  })

  ipcMain.handle('ai:plan', (_e, req: PlanRequest) => plan(req))
}
