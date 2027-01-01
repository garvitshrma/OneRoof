// The oneroof server. One job for now: write commit notes for oneroof users,
// so people without their own AI key still get good notes.
//
//   POST /v1/pass          { githubToken }  -> { pass, expiresAt }
//   POST /v1/commit-note   { summary }      -> { note }   (header: Authorization: Bearer <pass>)
//   POST /v1/hello         { install, version } -> { ok }  (the daily count of people using oneroof)
//
// Rules it keeps:
// - A GitHub token passes through once, to check who the person is. It is never stored.
// - The prompt lives here, so this can only write commit notes, never be a free chatbot.
// - Limits per person per day, a cap for everyone together, and no brand-new accounts.
// - Nothing about the code is logged or stored. Only a count of notes per day.

type D1Result<T> = { results?: T[] }
type D1Statement = {
  bind: (...values: unknown[]) => D1Statement
  first: <T>() => Promise<T | null>
  run: () => Promise<unknown>
  all: <T>() => Promise<D1Result<T>>
}
type Env = {
  AI: { run: (model: string, input: unknown) => Promise<unknown> }
  DB: { prepare: (sql: string) => D1Statement }
  PASS_SECRET: string
  NOTES_PER_USER_PER_DAY: string
  NOTES_PER_DAY_FOR_EVERYONE: string
  MIN_ACCOUNT_AGE_DAYS: string
  // Vercel integration ("Connect Vercel" in oneroof)
  VERCEL_CLIENT_ID: string
  VERCEL_CLIENT_SECRET: string
  VERCEL_SLUG: string
}

// Tried in order: if Cloudflare retires one, the next one answers.
// Gemma 4 first: about 3x cheaper, under a second on small changes, but it can
// stall on big ones. Then Mistral Small: dearer, but steady (about 2 seconds).
// (Qwen 3 30B was retired on 2026-11-20.)
const MODELS = ['@cf/google/gemma-4-26b-a4b-it', '@cf/mistralai/mistral-small-3.1-24b-instruct']
const MAX_SUMMARY = 7000
const PASS_DAYS = 30

const SYSTEM = `You write the note saved with each change to a person's project, the way they would tell a friend what they just did.
Describe what the project or app can now do, or what got fixed, from the point of view of someone using it.
Plain everyday words. Never mention function names, variable names, file names, APIs, "UI", "flow", "integration" or other code words. No backticks.

First line: under 60 characters, starting with a verb like Add, Fix, Improve, Update or Remove.
Good: "Show prices in rupees on the menu page"  "Fix the menu not opening on phones"  "Add a contact form to the home page"
Bad: "Add formatPrice and CurrencyContext"  "Update UI components and checkout flow"

Only say what the changed lines show. Never guess at things you can't see in them, like how the page is ordered, how fast it is, or how it looks, and never pad a note with extra points.

The changes start with their size. A small change gets the first line and nothing else.
Only when it says the change is big, you may add a blank line and 2 or 3 short lines starting with "- ", each a different thing the changed lines really show, in the same plain words.
Good: "- Orders now show the delivery time"
Bad: "- Add deliveryEta field to OrderCard props"  "- The list now shows the newest first" (when nothing about the order changed)
Never copy these examples: describe the actual changes.

No quotes, no full stop at the end of the first line, no prefixes like "feat:", no emoji, nothing else.`

// --- Small helpers ---

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  })

// Errors carry a code the app understands, plus words for a person
const fail = (status: number, code: string, message: string): Response =>
  json({ error: code, message }, status)

const enc = new TextEncoder()

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let s = ''
  for (const b of arr) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromB64url(text: string): Uint8Array<ArrayBuffer> {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(s, (c) => c.charCodeAt(0))
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify'
  ])
}

// --- The oneroof pass: "GitHub user 12345, valid until ...", signed by this server ---

type Pass = { uid: number; exp: number; born?: number } // born: GitHub account creation (ms)

async function makePass(
  env: Env,
  uid: number,
  born: number
): Promise<{ pass: string; exp: number }> {
  const exp = Date.now() + PASS_DAYS * 86_400_000
  const body = b64url(enc.encode(JSON.stringify({ uid, exp, born } satisfies Pass)))
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env.PASS_SECRET), enc.encode(body))
  return { pass: `${body}.${b64url(sig)}`, exp }
}

async function readPass(env: Env, header: string | null): Promise<Pass | null> {
  const token = header?.match(/^Bearer\s+(\S+)$/)?.[1]
  const [body, sig] = token?.split('.') ?? []
  if (!body || !sig) return null
  try {
    const ok = await crypto.subtle.verify(
      'HMAC',
      await hmacKey(env.PASS_SECRET),
      fromB64url(sig),
      enc.encode(body)
    )
    if (!ok) return null
    const pass = JSON.parse(new TextDecoder().decode(fromB64url(body))) as Pass
    if (typeof pass.uid !== 'number' || typeof pass.exp !== 'number' || pass.exp < Date.now()) return null
    return pass
  } catch {
    return null
  }
}

// --- Counting notes ---

// Which part was running when something broke (for the log)
let step = 'start'

const today = (): string => new Date().toISOString().slice(0, 10)

// Adds one and returns the new count, in one step (no two notes can sneak past)
async function countNote(env: Env, uid: number): Promise<number> {
  const row = await env.DB.prepare(
    `INSERT INTO usage (day, user_id, notes) VALUES (?, ?, 1)
     ON CONFLICT (day, user_id) DO UPDATE SET notes = notes + 1
     RETURNING notes`
  )
    .bind(today(), uid)
    .first<{ notes: number }>()
  return row?.notes ?? 0
}

// --- Routes ---

async function handlePass(req: Request, env: Env): Promise<Response> {
  const body = (await req.json().catch(() => null)) as { githubToken?: unknown } | null
  const token = typeof body?.githubToken === 'string' ? body.githubToken.trim() : ''
  if (!token || token.length > 400) return fail(400, 'bad-request', 'Sign in to GitHub in oneroof first')

  const res = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'oneroof-api'
    }
  })
  if (res.status === 401) return fail(401, 'github-signed-out', 'GitHub no longer accepts this sign-in')
  if (!res.ok) return fail(502, 'github-unavailable', "GitHub didn't answer. Try again in a minute.")
  const user = (await res.json()) as { id?: number; created_at?: string }
  if (typeof user.id !== 'number') return fail(502, 'github-unavailable', "GitHub didn't answer properly")

  const born = Date.parse(user.created_at ?? '') || Date.now()
  const { pass, exp } = await makePass(env, user.id, born)
  return json({ pass, expiresAt: exp })
}

// Keeps the first line and any "- " bullets; drops thinking and code marks
function tidy(text: string): string | null {
  const lines = text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```[a-z]*/gi, '')
    .replace(/`/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  if (!lines.length) return null
  const subject = lines[0].replace(/^["'*]+|["'*]+$/g, '').replace(/\.$/, '').slice(0, 72)
  const bullets = lines
    .slice(1)
    .filter((l) => /^[-*•]\s+\S/.test(l))
    .slice(0, 4)
    .map((l) => '- ' + l.replace(/^[-*•]\s+/, '').slice(0, 100))
  if (subject.length < 3) return null
  return bullets.length ? `${subject}\n\n${bullets.join('\n')}` : subject
}

// Workers AI answers in different shapes depending on the model
function partsText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === 'string' ? p : ((p as { text?: string })?.text ?? '')))
      .join('')
  }
  return ''
}

function answerText(out: unknown): string {
  const o = out as Record<string, unknown> | null
  if (!o) return ''
  if (typeof o.response === 'string') return o.response
  const choice = (o.choices as Array<Record<string, unknown>> | undefined)?.[0]
  const message = choice?.message as Record<string, unknown> | undefined
  return (
    partsText(message?.content) ||
    (typeof choice?.text === 'string' ? choice.text : '') ||
    (typeof o.output_text === 'string' ? o.output_text : '') ||
    (o.result ? answerText(o.result) : '')
  )
}

// For the log when an answer comes back empty: its shape, never its words
function shapeOf(out: unknown): string {
  const o = out as Record<string, unknown> | null
  const choice = (o?.choices as Array<Record<string, unknown>> | undefined)?.[0]
  const message = choice?.message as Record<string, unknown> | undefined
  const usage = o?.usage as Record<string, unknown> | undefined
  return JSON.stringify({
    finish: choice?.finish_reason ?? null,
    thought: typeof message?.reasoning === 'string' ? message.reasoning.length : 0,
    contentType: message ? typeof message.content : typeof o?.response,
    tokensIn: usage?.prompt_tokens ?? null,
    tokensOut: usage?.completion_tokens ?? null,
    neurons: usage?.neurons ?? null
  })
}

// A retired or unknown model fails with a clear code; anything else is a real problem
const GONE = /\b(5028|5007)\b|deprecated|no such model|not found/i

// Each model gets this long before the next one is tried
const MODEL_TIME_MS = 8_000

class TookTooLong extends Error {}

function withTimeLimit<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new TookTooLong(`no answer after ${ms / 1000}s`)), ms)
    work.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e))
    )
  })
}

// Tries each model in order until one writes a note. A model is skipped when
// it's retired, too slow, or answers with no text (thinking models can spend
// their whole budget thinking). Every attempt is logged: model, time, outcome.
async function runModel(env: Env, summary: string): Promise<{ note: string } | { empty: unknown }> {
  let lastEmpty: unknown = null
  for (const model of MODELS) {
    const started = Date.now()
    const name = model.split('/').pop()
    let out: unknown
    try {
      out = await withTimeLimit(
        env.AI.run(model, {
          messages: [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: `Changes:\n\n${summary}` }
          ],
          max_tokens: 300,
          temperature: 0.2,
          // Gemma thinks first by default; a commit note needs no thinking
          ...(model.includes('gemma') ? { chat_template_kwargs: { enable_thinking: false } } : {})
        }),
        MODEL_TIME_MS
      )
    } catch (err) {
      const ms = Date.now() - started
      if (err instanceof TookTooLong) {
        console.log(`${name}: too slow (${ms}ms), trying the next one`)
        continue
      }
      if (!GONE.test(String((err as Error)?.message))) throw err
      console.log(`${name}: unavailable, trying the next one`)
      continue
    }
    const ms = Date.now() - started
    const note = tidy(answerText(out))
    if (note) {
      console.log(`${name}: wrote a note in ${ms}ms ${shapeOf(out)}`)
      return { note }
    }
    console.log(`${name}: empty answer in ${ms}ms ${shapeOf(out)}`)
    lastEmpty = out
  }
  return { empty: lastEmpty }
}

// The daily count: one row per computer per day. `install` is a random number
// oneroof made on that computer; nothing else about the person is kept, and
// the request's address isn't read or stored.
async function handleHello(req: Request, env: Env): Promise<Response> {
  const body = (await req.json().catch(() => null)) as { install?: unknown; version?: unknown } | null
  const install = typeof body?.install === 'string' ? body.install.toLowerCase() : ''
  const version = typeof body?.version === 'string' ? body.version : ''
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(install) || !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version))
    return fail(400, 'bad-request', 'Not a oneroof hello')
  const day = new Date().toISOString().slice(0, 10)
  await env.DB.prepare(
    'INSERT INTO hellos (day, install, version) VALUES (?, ?, ?) ON CONFLICT(day, install) DO UPDATE SET version = excluded.version'
  )
    .bind(day, install, version)
    .run()
  await env.DB.prepare('INSERT OR IGNORE INTO installs (install, first_day) VALUES (?, ?)').bind(install, day).run()
  return json({ ok: true })
}

async function handleNote(req: Request, env: Env): Promise<Response> {
  const pass = await readPass(env, req.headers.get('Authorization'))
  if (!pass) return fail(401, 'pass-invalid', 'Sign in again to get free notes')

  // Free notes start once the GitHub account is a month old (stops throwaway accounts)
  const ageDays = (Date.now() - (pass.born ?? 0)) / 86_400_000
  if (!(ageDays >= Number(env.MIN_ACCOUNT_AGE_DAYS))) {
    return fail(403, 'account-too-new', 'Free notes start once your GitHub account is a month old')
  }

  const body = (await req.json().catch(() => null)) as { summary?: unknown } | null
  const summary = typeof body?.summary === 'string' ? body.summary : ''
  if (!summary.trim()) return fail(400, 'bad-request', 'Nothing to describe')
  if (summary.length > MAX_SUMMARY) return fail(413, 'too-big', 'This change is too big for a free note')

  step = 'counting'
  if ((await countNote(env, pass.uid)) > Number(env.NOTES_PER_USER_PER_DAY)) {
    return fail(429, 'daily-limit', "You've used today's free notes. They come back tomorrow.")
  }
  if ((await countNote(env, 0)) > Number(env.NOTES_PER_DAY_FOR_EVERYONE)) {
    return fail(429, 'busy-today', "oneroof's free notes are used up for today. They come back tomorrow.")
  }

  step = 'ai'
  const result = await runModel(env, summary)
  if (!('note' in result)) return fail(502, 'empty-answer', 'The AI sent an empty answer')
  return json({ note: result.note })
}

// ───────────── Vercel ─────────────
// oneroof connects to Vercel as an integration. The flow:
//  1. oneroof opens vercel.com/integrations/<slug>/new?state=<random>
//  2. The person clicks Connect; Vercel sends them to /vercel/callback here
//  3. This server swaps the code for the installation id and keeps it under the state
//  4. oneroof claims it with /v1/vercel/claim (state + oneroof pass)
//  5. Whenever oneroof needs to call Vercel, /v1/vercel/token gives a 1-hour token
// The integration's secret never leaves this server; no token is ever stored.

const CALLBACK = 'https://oneroof-api.oneroof.workers.dev/vercel/callback'
const STATE = /^[A-Za-z0-9_-]{32,128}$/
const CLAIM_MINUTES = 15

function page(title: string, text: string, link?: { href: string; label: string }): Response {
  const esc = (t: string): string =>
    t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#101218;color:#ececee;font:16px/1.5 system-ui,sans-serif}
main{max-width:420px;padding:32px;text-align:center}h1{font-size:22px;margin:0 0 8px}p{color:#9a9aa1;margin:0 0 22px}
a{display:inline-block;padding:10px 18px;border-radius:999px;background:#232327;color:#ececee;text-decoration:none;border:1px solid #34343a}</style></head>
<body><main><h1>${esc(title)}</h1><p>${esc(text)}</p>${link ? `<a href="${esc(link.href)}">${esc(link.label)}</a>` : ''}</main></body></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  )
}

async function vercelTokenRequest(env: Env, form: Record<string, string>, basic: boolean): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' }
  if (basic) headers.Authorization = `Basic ${btoa(`${env.VERCEL_CLIENT_ID}:${env.VERCEL_CLIENT_SECRET}`)}`
  return fetch('https://api.vercel.com/v2/oauth/access_token', {
    method: 'POST',
    headers,
    body: new URLSearchParams(form)
  })
}

// Step 3: Vercel sends the person here after they click Connect
async function handleVercelCallback(url: URL, env: Env): Promise<Response> {
  const code = url.searchParams.get('code') ?? ''
  const state = url.searchParams.get('state') ?? ''
  const next = url.searchParams.get('next') ?? ''
  const back = /^https:\/\/vercel\.com\//.test(next) ? { href: next, label: 'Back to Vercel' } : undefined
  if (!code || !STATE.test(state)) {
    return page('Start from oneroof', 'Open oneroof and press Connect Vercel there, so it knows this connection is yours.', back)
  }
  const res = await vercelTokenRequest(
    env,
    {
      client_id: env.VERCEL_CLIENT_ID,
      client_secret: env.VERCEL_CLIENT_SECRET,
      code,
      redirect_uri: CALLBACK
    },
    false
  )
  const data = (await res.json().catch(() => ({}))) as {
    installation_id?: string
    team_id?: string | null
    error?: string | { code?: string; message?: string }
    error_description?: string
  }
  const installation = data.installation_id ?? url.searchParams.get('configurationId') ?? ''
  if (!res.ok || !installation) {
    // Vercel's own reason (never the code or the secret)
    const why =
      typeof data.error === 'string'
        ? `${data.error} ${data.error_description ?? ''}`
        : `${data.error?.code ?? ''} ${data.error?.message ?? ''}`
    console.error(
      `vercel callback: code exchange failed (${res.status}) ${why.trim()} [client id set: ${!!env.VERCEL_CLIENT_ID}, secret set: ${!!env.VERCEL_CLIENT_SECRET}]`
    )
    return page("Vercel didn't finish connecting", 'Go back to oneroof and press Connect Vercel again.', back)
  }
  // The token from this exchange is deliberately not kept (Vercel: use short-lived tokens)
  await env.DB.prepare(
    `INSERT INTO vercel_pending (state, installation_id, team_id, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (state) DO UPDATE SET installation_id = excluded.installation_id, team_id = excluded.team_id, created_at = excluded.created_at`
  )
    .bind(state, installation, data.team_id ?? url.searchParams.get('teamId'), Date.now())
    .run()
  return page('Vercel is connected', 'You can go back to oneroof now. It picks up the connection by itself.', back)
}

type Install = { installation_id: string; team_id: string | null }

// Step 4: oneroof claims the connection it started
async function handleVercelClaim(req: Request, env: Env, pass: Pass): Promise<Response> {
  const body = (await req.json().catch(() => null)) as { state?: unknown } | null
  const state = typeof body?.state === 'string' ? body.state : ''
  if (!STATE.test(state)) return fail(400, 'bad-request', 'Start the Vercel connection from oneroof')
  const row = await env.DB.prepare(
    'SELECT installation_id, team_id FROM vercel_pending WHERE state = ? AND created_at > ?'
  )
    .bind(state, Date.now() - CLAIM_MINUTES * 60_000)
    .first<Install>()
  if (!row) return fail(404, 'not-yet', 'Waiting for you to press Connect on Vercel')
  await env.DB.prepare('DELETE FROM vercel_pending WHERE state = ?').bind(state).run()
  await env.DB.prepare(
    `INSERT INTO vercel_installs (user_id, installation_id, team_id) VALUES (?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET installation_id = excluded.installation_id, team_id = excluded.team_id`
  )
    .bind(pass.uid, row.installation_id, row.team_id)
    .run()
  return json({ connected: true, teamId: row.team_id })
}

async function installFor(env: Env, pass: Pass): Promise<Install | null> {
  return env.DB.prepare('SELECT installation_id, team_id FROM vercel_installs WHERE user_id = ?')
    .bind(pass.uid)
    .first<Install>()
}

async function shortLivedToken(env: Env, install: Install): Promise<{ token: string; expiresIn: number } | 'gone'> {
  const res = await vercelTokenRequest(
    env,
    { grant_type: 'client_credentials', installation_id: install.installation_id },
    true
  )
  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string
    expires_in?: number
    error?: string
  }
  if (data.error === 'invalid_grant') return 'gone' // uninstalled on vercel.com
  if (!res.ok || !data.access_token) {
    console.error(`vercel token: ${res.status} ${data.error ?? ''}`)
    throw new Error('vercel token request failed')
  }
  return { token: data.access_token, expiresIn: data.expires_in ?? 3600 }
}

// Step 5: a fresh 1-hour token for this person's Vercel
async function handleVercelToken(env: Env, pass: Pass): Promise<Response> {
  const install = await installFor(env, pass)
  if (!install) return fail(401, 'vercel-not-connected', 'Connect Vercel in oneroof first')
  const t = await shortLivedToken(env, install)
  if (t === 'gone') {
    await env.DB.prepare('DELETE FROM vercel_installs WHERE user_id = ?').bind(pass.uid).run()
    return fail(401, 'vercel-not-connected', 'oneroof was removed from your Vercel account. Connect it again.')
  }
  return json({ token: t.token, expiresIn: t.expiresIn, teamId: install.team_id })
}

// Sign out: remove the integration from the person's Vercel account too
async function handleVercelDisconnect(env: Env, pass: Pass): Promise<Response> {
  const install = await installFor(env, pass)
  if (install) {
    const t = await shortLivedToken(env, install).catch(() => 'gone' as const)
    if (t !== 'gone') {
      const team = install.team_id ? `?teamId=${encodeURIComponent(install.team_id)}` : ''
      await fetch(
        `https://api.vercel.com/v1/integrations/configuration/${encodeURIComponent(install.installation_id)}${team}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${t.token}` } }
      ).catch(() => null)
    }
    await env.DB.prepare('DELETE FROM vercel_installs WHERE user_id = ?').bind(pass.uid).run()
  }
  return json({ disconnected: true })
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    // Only oneroof itself calls this. Web pages are turned away.
    if (req.headers.get('Origin')) return fail(403, 'forbidden', 'Not available from web pages')
    if (req.method === 'GET' && url.pathname === '/') return json({ ok: true, service: 'oneroof' })
    if (req.method === 'GET' && url.pathname === '/vercel/callback') {
      try {
        return await handleVercelCallback(url, env)
      } catch (err) {
        console.error(`failed at vercel callback: ${(err as Error)?.message}`)
        return page('Something went wrong', 'Go back to oneroof and press Connect Vercel again.')
      }
    }
    if (req.method !== 'POST') return fail(405, 'method', 'Use POST')
    if (!env.PASS_SECRET) return fail(500, 'setup', 'The server is missing its secret')
    step = url.pathname
    try {
      if (url.pathname === '/v1/pass') return await handlePass(req, env)
      if (url.pathname === '/v1/commit-note') return await handleNote(req, env)
      if (url.pathname === '/v1/hello') return await handleHello(req, env)
      if (url.pathname.startsWith('/v1/vercel/')) {
        const pass = await readPass(env, req.headers.get('Authorization'))
        if (!pass) return fail(401, 'pass-invalid', 'Sign in again')
        if (url.pathname === '/v1/vercel/claim') return await handleVercelClaim(req, env, pass)
        if (url.pathname === '/v1/vercel/token') return await handleVercelToken(env, pass)
        if (url.pathname === '/v1/vercel/disconnect') return await handleVercelDisconnect(env, pass)
      }
      return fail(404, 'not-found', 'Not found')
    } catch (err) {
      // The log gets the step and the error's own words, never the request.
      // The person gets no details: they could include their code.
      console.error(`failed at ${step}: ${(err as Error)?.name}: ${(err as Error)?.message}`)
      return fail(500, 'server-error', `The oneroof server had a problem (${step})`)
    }
  }
}
