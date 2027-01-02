import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { announceAccounts, cachedAccount } from './accounts'
import { spawn } from 'child_process'
import { createHash } from 'crypto'
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { join, relative, resolve, sep } from 'path'
import * as pty from 'node-pty'
import { findClaude } from './claude-code'
import { isPickedFolder } from './folders'
import { mcpBridgeServer, turnOnMcp } from './mcp'
import { writeJsonAtomic } from './storage'

// The Claude panel: the person's own Claude Code, running inside oneroof in
// their project folder, signed in with their own Claude account. oneroof only
// draws the window around it (colours, header, starter buttons) and connects
// it to oneroof's MCP server, so Claude can see the live preview and what the
// person circled. Claude Code's own screen is shown as it is.
//
// One Claude per project: switching projects in oneroof shows that project's
// Claude, and the others keep running. A few at most; the one used longest ago
// closes when there are too many. A project's Claude that was closed picks up
// its last conversation when it starts again (claude --continue).

type Session = {
  proc: pty.IPty
  folder: string
  buffer: string // recent output, so a reopened panel shows where things are
  usedAt: number
  lastOutput: number // when Claude last printed anything (quiet means done or waiting)
  printed: number // how much Claude has printed in all, to read only what came after a request
}

const MAX_BUFFER = 256 * 1024
const MAX_SESSIONS = 3
const sessions = new Map<string, Session>() // folder -> its Claude

// Tools that only look: Claude may use them without asking each time
const EYES = [
  'mcp__oneroof__get_selection',
  'mcp__oneroof__look_at_preview',
  'mcp__oneroof__get_preview',
  'mcp__oneroof__open_preview',
  'mcp__oneroof__list_projects',
  'mcp__oneroof__get_status'
]

const NOTE = [
  "You're running inside oneroof, a desktop app that shows the user's project live in a preview while you work.",
  'The user may not be a developer: explain things in plain words and keep answers short.',
  'Use get_selection when they talk about something they circled or pointed at.',
  "After a visual change, call look_at_preview to see the result and fix anything that looks wrong before saying you're done.",
  'Use get_preview to read errors from the running site.',
  'When they ask for a change, make exactly that change and nothing else: keep every colour, size, animation and layout they did not mention as it is.',
  "Never swap their request for a different fix you think is better. If doing exactly what they asked would cause a problem (for example text they can't read), don't change anything yet: in one short line say the problem and give two or three choices, on a line that starts with 'Quick question:'.",
  "If you aren't sure what they mean, ask the same way instead of guessing."
].join(' ')

const key = (folder: string): string => {
  const dir = resolve(folder)
  return process.platform === 'win32' ? dir.toLowerCase() : dir
}

function send(channel: string, data?: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, data)
  }
}

// Projects that have had a Claude conversation, so a new start continues it
const usedFile = (): string => join(app.getPath('userData'), 'claude-panel-used.json')
let used: Set<string> | null = null
function usedFolders(): Set<string> {
  if (used) return used
  try {
    used = new Set(JSON.parse(readFileSync(usedFile(), 'utf8')) as string[])
  } catch {
    used = new Set()
  }
  return used
}
function markUsed(folder: string): void {
  const u = usedFolders()
  if (u.has(key(folder))) return
  u.add(key(folder))
  writeJsonAtomic(usedFile(), [...u])
}

// oneroof's MCP server and note for this Claude only, in files (nothing to
// quote on the command line)
function panelFiles(): { mcp: string; note: string } {
  const dir = app.getPath('userData')
  const mcp = join(dir, 'claude-panel-mcp.json')
  const note = join(dir, 'claude-panel-note.txt')
  writeFileSync(mcp, JSON.stringify({ mcpServers: { oneroof: mcpBridgeServer() } }, null, 2))
  writeFileSync(note, NOTE)
  return { mcp, note }
}

// ───── Model, effort and usage, from Claude Code's own status line ─────
// Claude Code hands a status line command a JSON summary of the session after
// each turn: the model, effort, context and the plan's 5-hour and weekly
// limits. oneroof gives its panel's Claude a tiny script that saves that JSON,
// so the panel can show it. Only for Claudes oneroof starts; the person's own
// settings files aren't touched.

const statusDir = (): string => join(app.getPath('userData'), 'claude-status')
const slash = (p: string): string => p.replace(/\\/g, '/') // Git Bash eats backslashes

function statusFiles(dir: string): { settings: string; out: string } {
  const root = statusDir()
  mkdirSync(root, { recursive: true })
  const id = createHash('sha1').update(key(dir)).digest('hex').slice(0, 12)
  const out = join(root, `${id}.json`)
  const settings = join(root, `${id}.settings.json`)
  let command: string
  if (process.platform === 'win32') {
    // Claude Code runs status lines through Git Bash or PowerShell; this works in both
    const script = join(root, 'save-status.ps1')
    writeFileSync(
      script,
      [
        'param([string]$Out)',
        '$raw = [Console]::In.ReadToEnd()',
        'try { [IO.File]::WriteAllText($Out, $raw) } catch {}'
      ].join('\r\n')
    )
    command = `powershell -NoProfile -ExecutionPolicy Bypass -File "${slash(script)}" "${slash(out)}"`
  } else {
    const script = join(root, 'save-status.sh')
    writeFileSync(script, 'cat > "$1"\n')
    command = `sh "${script}" "${out}"`
  }
  writeFileSync(settings, JSON.stringify({ statusLine: { type: 'command', command } }))
  return { settings, out }
}

export type ClaudeUsage = {
  model?: string
  effort?: string
  fiveHour?: { percent: number; resetsAt?: number }
  week?: { percent: number; resetsAt?: number }
  context?: number // percent of the context window used
  at: number
}

function readUsage(folder: string): ClaudeUsage | null {
  const id = createHash('sha1').update(key(folder)).digest('hex').slice(0, 12)
  let j: Record<string, unknown>
  try {
    j = JSON.parse(readFileSync(join(statusDir(), `${id}.json`), 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }
  const get = (path: string): unknown =>
    path
      .split('.')
      .reduce<unknown>(
        (v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined),
        j
      )
  const num = (path: string): number | undefined => {
    const v = get(path)
    return typeof v === 'number' && isFinite(v) ? v : undefined
  }
  const limit = (name: string): ClaudeUsage['fiveHour'] => {
    const percent = num(`rate_limits.${name}.used_percentage`)
    if (percent === undefined) return undefined
    const resets = num(`rate_limits.${name}.resets_at`)
    return { percent, resetsAt: resets ? resets * 1000 : undefined }
  }
  const model = get('model.display_name')
  const effort = get('effort.level')
  return {
    model: typeof model === 'string' ? model : undefined,
    effort: typeof effort === 'string' ? effort : undefined,
    fiveHour: limit('five_hour'),
    week: limit('seven_day'),
    context: num('context_window.used_percentage'),
    at: Date.now()
  }
}

// After a request: wait until Claude goes quiet, then say whether it finished or is asking something
export function claudeSettled(
  folder: string,
  quietMs = 5000,
  maxMs = 15 * 60_000
): Promise<'done' | 'needs-you' | 'stopped' | 'timeout'> {
  const k = key(folder)
  const started = Date.now()
  const from = sessions.get(k)?.printed ?? 0 // read only what Claude prints from now on
  return new Promise((done) => {
    const t = setInterval(() => {
      const s = sessions.get(k)
      const now = Date.now()
      if (!s) {
        clearInterval(t)
        return done('stopped')
      }
      if (now - started > maxMs) {
        clearInterval(t)
        return done('timeout')
      }
      if (now - started < 4000 || now - s.lastOutput < quietMs) return
      clearInterval(t)
      // A question on screen (permission to edit a file, or Claude asking which
      // way to go) means it's waiting for the person
      const fresh = Math.min(s.printed - from, s.buffer.length, 6000)
      const tail = s.buffer
        .slice(s.buffer.length - fresh)
        // eslint-disable-next-line no-control-regex
        .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
      done(
        /Quick question:|Do you want|Would you like|\(y\/n\)|❯\s*1\.|Yes, and don/i.test(tail)
          ? 'needs-you'
          : 'done'
      )
    }, 1000)
  })
}

export type PanelStatus = {
  found: boolean
  where?: string
  running: boolean // a Claude is running for this folder
  folder: string | null
  others: number // Claudes running for other projects
}

export function panelStatus(folder?: string): PanelStatus {
  const r = findClaude()
  const s = folder ? sessions.get(key(folder)) : undefined
  return {
    found: !!r,
    where: r?.where,
    running: !!s,
    folder: s?.folder ?? null,
    others: sessions.size - (s ? 1 : 0)
  }
}

// Too many running: close the one used longest ago (never the one asked for)
function makeRoom(keep: string): void {
  while (sessions.size >= MAX_SESSIONS) {
    const oldest = [...sessions.values()]
      .filter((s) => key(s.folder) !== keep)
      .sort((a, b) => a.usedAt - b.usedAt)[0]
    if (!oldest) return
    stopClaude(oldest.folder)
  }
}

function spawnClaude(
  dir: string,
  cols: number,
  rows: number,
  prompt?: string,
  resume = false
): void {
  const r = findClaude()
  if (!r) throw new Error("Claude Code isn't on this computer yet")
  turnOnMcp() // the eyes need oneroof's MCP server running (it stays on this computer)

  const files = panelFiles()
  // --mcp-config and --allowedTools take several values, so the one-value
  // --append-system-prompt-file goes last: the prompt after it stays a prompt
  const args = [
    ...r.prefix,
    ...(resume ? ['--continue'] : []),
    '--mcp-config',
    files.mcp,
    '--allowedTools',
    EYES.join(','),
    '--settings',
    statusFiles(dir).settings,
    // Pictures pasted into the panel are saved here; Claude may read them without asking
    '--add-dir',
    imagesDir(),
    '--append-system-prompt-file',
    files.note,
    ...(prompt ? [prompt] : [])
  ]
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(r.env)) if (typeof v === 'string') env[k] = v
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.FORCE_COLOR = '1'

  const proc = pty.spawn(r.command, args, {
    name: 'xterm-256color',
    cols: Math.max(20, Math.floor(cols) || 80),
    rows: Math.max(5, Math.floor(rows) || 24),
    cwd: dir,
    env
  })
  const k = key(dir)
  const s: Session = {
    proc,
    folder: dir,
    buffer: '',
    usedAt: Date.now(),
    lastOutput: Date.now(),
    printed: 0
  }
  const startedAt = Date.now()
  sessions.set(k, s)
  markUsed(dir)
  proc.onData((data) => {
    if (sessions.get(k) !== s) return
    s.buffer = (s.buffer + data).slice(-MAX_BUFFER)
    s.lastOutput = Date.now()
    s.printed += data.length
    send('claude:data', { folder: dir, data })
  })
  proc.onExit(({ exitCode }) => {
    if (sessions.get(k) !== s) return
    sessions.delete(k)
    // Nothing to continue after all (Claude stops at once): start fresh instead
    if (resume && Date.now() - startedAt < 4000) {
      try {
        spawnClaude(dir, cols, rows, prompt, false)
        return
      } catch {
        /* report it as stopped below */
      }
    }
    send('claude:exit', { folder: dir, code: exitCode })
  })
  send('claude:started', { folder: dir })
}

export function startClaude(
  folder: string,
  cols: number,
  rows: number,
  prompt?: string
): PanelStatus {
  const dir = resolve(folder)
  if (!isPickedFolder(dir))
    throw new Error('Claude can only work in a project folder you picked in oneroof')
  const existing = sessions.get(key(dir))
  if (existing) {
    existing.usedAt = Date.now()
    if (prompt) writePrompt(dir, prompt)
    return panelStatus(dir)
  }
  makeRoom(key(dir))
  // A project that had a conversation before picks it up again
  spawnClaude(dir, cols, rows, prompt, usedFolders().has(key(dir)))
  return panelStatus(dir)
}

export function stopClaude(folder: string): void {
  const k = key(folder)
  const s = sessions.get(k)
  sessions.delete(k)
  try {
    s?.proc.kill()
  } catch {
    /* already gone */
  }
  if (s) send('claude:exit', { folder: s.folder, code: 0 })
}

function stopAll(): void {
  for (const s of [...sessions.values()]) stopClaude(s.folder)
}

// ───── The person's Claude account, as Claude Code itself reports it ─────
// `claude auth status` prints JSON and exits 0 when signed in, 1 when not.
// oneroof only reads it to show it in Settings; nothing about it is stored.

export type ClaudeAccount = {
  installed: boolean
  signedIn: boolean
  method?: string // claude.ai (a Pro or Max plan), api_key, oauth_token…
  email?: string
  plan?: string
  error?: string
}

function runClaude(
  args: string[],
  ms: number
): Promise<{ code: number | null; out: string; err: string }> {
  const r = findClaude()
  if (!r) return Promise.resolve({ code: null, out: '', err: "Claude Code isn't installed" })
  return new Promise((done) => {
    let out = ''
    let err = ''
    const p = spawn(r.command, [...r.prefix, ...args], { env: r.env, windowsHide: true })
    const t = setTimeout(() => p.kill(), ms)
    p.stdout?.on('data', (d) => (out += d))
    p.stderr?.on('data', (d) => (err += d))
    p.on('error', (e) => {
      clearTimeout(t)
      done({ code: null, out, err: e.message })
    })
    p.on('close', (code) => {
      clearTimeout(t)
      done({ code, out, err })
    })
  })
}

// The first string field whose name matches, anywhere in the JSON
function findField(value: unknown, name: RegExp, depth = 0): string | undefined {
  if (!value || typeof value !== 'object' || depth > 3) return undefined
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (name.test(k) && typeof v === 'string' && v) return v
  }
  for (const v of Object.values(value as Record<string, unknown>)) {
    const found = findField(v, name, depth + 1)
    if (found) return found
  }
  return undefined
}

async function claudeAccount(): Promise<ClaudeAccount> {
  if (!findClaude()) return { installed: false, signedIn: false }
  const { code, out, err } = await runClaude(['auth', 'status'], 15_000)
  try {
    const j = JSON.parse(out) as Record<string, unknown>
    const method = typeof j.authMethod === 'string' ? j.authMethod : undefined
    return {
      installed: true,
      signedIn: code === 0 && method !== 'none',
      method,
      email: findField(j, /email/i),
      plan: findField(j, /subscription|plan/i)
    }
  } catch {
    // An older Claude Code without `auth status`: it's installed, the rest is unknown
    return {
      installed: true,
      signedIn: code === 0,
      error: code === 0 ? undefined : err.trim().split('\n').pop()
    }
  }
}

// Sign in: Claude Code opens its own sign-in page in the browser and waits.
// Resolves once it's done (or failed), with the account as it is then.
let signingIn: ReturnType<typeof spawn> | null = null
async function claudeSignIn(): Promise<ClaudeAccount> {
  const r = findClaude()
  if (!r) return { installed: false, signedIn: false }
  signingIn?.kill()
  const result = await new Promise<{ code: number | null; err: string }>((done) => {
    let err = ''
    const p = spawn(r.command, [...r.prefix, 'auth', 'login'], { env: r.env, windowsHide: true })
    signingIn = p
    const t = setTimeout(() => p.kill(), 10 * 60_000)
    p.stdout?.on('data', (d) => (err += d))
    p.stderr?.on('data', (d) => (err += d))
    p.on('error', (e) => done({ code: null, err: e.message }))
    p.on('close', (code) => {
      clearTimeout(t)
      done({ code, err })
    })
  })
  signingIn = null
  const account = await claudeAccount()
  if (!account.signedIn && result.code !== 0) {
    const last = result.err.trim().split(/\r?\n/).pop()
    account.error = last
      ? `${last} If it needs a terminal, open the Claude panel and type /login.`
      : 'Sign-in didn’t finish. You can also open the Claude panel and type /login.'
  }
  return account
}

// Type a request into a project's Claude and press Enter
function writePrompt(folder: string, text: string): void {
  const s = sessions.get(key(folder))
  if (!s) return
  s.usedAt = Date.now()
  const oneLine = text.replace(/\r?\n+/g, ' ').trim()
  s.proc.write(oneLine)
  setTimeout(() => s.proc.write('\r'), 120) // after the text lands, like a person would
}

// Point and change, sent to Claude: start it if needed, then ask. Claude works in
// the project folder; when the website lives in a subfolder (frontend/), it's told so.
export function askClaude(folder: string, request: string, siteFolder?: string | null): void {
  const sub =
    siteFolder && resolve(siteFolder) !== resolve(folder)
      ? relative(resolve(folder), resolve(siteFolder)).split(sep).join('/')
      : ''
  const where = sub && !sub.startsWith('..') ? ` The website is in the ${sub}/ folder.` : ''
  sendToClaude(
    folder,
    `I circled something in oneroof's live preview and said: "${request}".${where} Use get_selection to see what I circled, make the change, then check it with look_at_preview.`
  )
}

// Any request for a project's Claude: show the panel, start Claude if needed, ask
export function sendToClaude(folder: string, prompt: string): void {
  if (!findClaude())
    throw new Error("Claude Code isn't installed yet. Open the Claude panel to install it")
  // Start first: if Claude can't start, the person sees why instead of an idle panel
  startClaude(folder, 100, 30, prompt)
  send('claude:open', { folder: resolve(folder) }) // the main window shows the panel
}

// One click to install Claude Code: Anthropic's own installer, exactly as its
// docs give it (no administrator rights needed). It puts claude in
// ~/.local/bin, where findClaude looks.
let installing: Promise<{ ok: boolean; error?: string }> | null = null

function installClaude(): Promise<{ ok: boolean; error?: string }> {
  if (installing) return installing
  const win = process.platform === 'win32'
  const [cmd, args] = win
    ? [
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          'irm https://claude.ai/install.ps1 | iex'
        ]
      ]
    : ['/bin/bash', ['-c', 'curl -fsSL https://claude.ai/install.sh | bash']]
  installing = new Promise((done) => {
    const lines: string[] = []
    const child = spawn(cmd, args, { windowsHide: true, env: process.env })
    const onOut = (d: Buffer): void => {
      for (const line of String(d).split(/\r?\n/)) {
        // eslint-disable-next-line no-control-regex -- terminal colour codes start with ESC
        const l = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim()
        if (!l) continue
        lines.push(l)
        send('claude:install-progress', l.slice(0, 200))
      }
    }
    child.stdout?.on('data', onOut)
    child.stderr?.on('data', onOut)
    const timer = setTimeout(() => child.kill(), 6 * 60 * 1000)
    child.on('error', (e) => {
      clearTimeout(timer)
      done({ ok: false, error: e.message })
    })
    child.on('close', () => {
      clearTimeout(timer)
      if (findClaude()) done({ ok: true })
      else {
        const last = lines.slice(-2).join(' ')
        done({
          ok: false,
          error: `The installer finished, but oneroof can't find Claude Code yet.${last ? ` It said: ${last}` : ''}`
        })
      }
    })
  }).finally(() => {
    installing = null
  }) as Promise<{ ok: boolean; error?: string }>
  return installing
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

// ───── Pictures pasted or dropped into the panel ─────
// Saved as files in oneroof's own folder; their path goes into Claude's message,
// and Claude reads the picture from there. Kept for a week.
const imagesDir = (): string => {
  const dir = join(app.getPath('userData'), 'claude-images')
  mkdirSync(dir, { recursive: true })
  return dir
}
const IMAGE_TYPES = ['png', 'jpg', 'jpeg', 'gif', 'webp']
function saveImage(bytes: unknown, ext: unknown): string {
  const kind = String(ext ?? '').toLowerCase()
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error('That picture is empty')
  if (bytes.length > 20 * 1024 * 1024) throw new Error('That picture is too big (20 MB at most)')
  if (!IMAGE_TYPES.includes(kind)) throw new Error('Only pictures can be pasted here')
  const dir = imagesDir()
  const week = Date.now() - 7 * 24 * 3600 * 1000
  for (const name of readdirSync(dir)) {
    try {
      if (statSync(join(dir, name)).mtimeMs < week) unlinkSync(join(dir, name))
    } catch {
      /* in use or gone */
    }
  }
  const file = join(dir, `picture-${Date.now()}.${kind === 'jpeg' ? 'jpg' : kind}`)
  writeFileSync(file, bytes)
  return file
}

export function registerClaudePanelIpc(): void {
  ipcMain.handle('claude:status', (_e, folder: unknown) => panelStatus(str(folder) || undefined))
  ipcMain.handle('claude:account', () => cachedAccount('claude', claudeAccount, 30_000))
  ipcMain.handle('claude:usage', (_e, folder: unknown) =>
    str(folder) ? readUsage(str(folder)) : null
  )
  ipcMain.handle('claude:sign-in', () => claudeSignIn().finally(() => announceAccounts('claude')))
  ipcMain.handle('claude:cancel-sign-in', () => {
    signingIn?.kill()
    signingIn = null
  })
  ipcMain.handle('claude:sign-out', async () => {
    await runClaude(['auth', 'logout'], 20_000)
    announceAccounts('claude')
    return claudeAccount()
  })
  ipcMain.handle('claude:buffer', (_e, folder: unknown) =>
    str(folder) ? (sessions.get(key(str(folder)))?.buffer ?? '') : ''
  )
  ipcMain.handle(
    'claude:start',
    (_e, folder: unknown, cols: unknown, rows: unknown, prompt: unknown) =>
      startClaude(
        str(folder),
        Number(cols),
        Number(rows),
        typeof prompt === 'string' && prompt.trim() ? prompt.slice(0, 4000) : undefined
      )
  )
  ipcMain.handle('claude:stop', (_e, folder: unknown) => str(folder) && stopClaude(str(folder)))
  ipcMain.on('claude:write', (_e, folder: unknown, data: unknown) => {
    const s = sessions.get(key(str(folder)))
    if (s && typeof data === 'string' && data.length <= 100_000) {
      s.usedAt = Date.now()
      s.proc.write(data)
    }
  })
  ipcMain.on('claude:resize', (_e, folder: unknown, cols: unknown, rows: unknown) => {
    const s = sessions.get(key(str(folder)))
    const c = Math.floor(Number(cols))
    const r = Math.floor(Number(rows))
    if (s && c >= 20 && r >= 5 && c < 1000 && r < 500) {
      try {
        s.proc.resize(c, r)
      } catch {
        /* the process just ended */
      }
    }
  })
  ipcMain.handle('claude:prompt', (_e, folder: unknown, text: unknown) => {
    if (typeof text === 'string' && text.trim()) writePrompt(str(folder), text.slice(0, 4000))
  })
  ipcMain.handle('claude:save-image', (_e, bytes: unknown, ext: unknown) => saveImage(bytes, ext))
  ipcMain.handle('claude:install', () => installClaude())
  ipcMain.handle('claude:install-page', () =>
    shell.openExternal('https://docs.claude.com/en/docs/claude-code/setup')
  )
  app.on('will-quit', stopAll)
}
