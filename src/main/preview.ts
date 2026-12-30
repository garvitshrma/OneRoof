import {
  cancelPoint,
  copySelection,
  pageCall,
  pageNote,
  pointAndAsk,
  type PointSelection
} from './point'
import { transcribe } from './ai'
import { applyWithAi, canUndo, undoLast } from './point-edit'
import { app, BrowserWindow, ipcMain, shell, WebContentsView } from 'electron'
import { spawn, spawnSync, type ChildProcess } from 'child_process'
import { createReadStream, existsSync, readFileSync, statSync, watch, type FSWatcher } from 'fs'
import { createServer, get as httpGet, type Server, type ServerResponse } from 'http'
import { createServer as netServer } from 'net'
import { basename, extname, join, normalize, resolve, sep } from 'path'
import { isPickedFolder } from './folders'
import { sourceLabelsConfig, sourceLabelsFailed } from './source-labels'
import { envFor, findNode, installNode, type NodeRuntime } from './runtime'
import { askClaude } from './claude-panel'
import { mainWindowRef } from './quick'
import { writeJsonAtomic } from './storage'

// Live preview: oneroof runs the project on this computer and shows it inside
// the quick tab, which grows into a bigger panel for it, so you can watch it
// change while an AI (or you) edits it. Node projects run their own dev script (Vite,
// Next and friends); a plain HTML folder gets a small built-in server that
// reloads the page when a file changes.

type Status =
  | 'idle'
  | 'needs-node'
  | 'installing-node'
  | 'installing'
  | 'starting'
  | 'running'
  | 'error'
  | 'stopped'

export type PreviewState = {
  folder: string
  name: string
  status: Status
  mode: 'dev' | 'start' | 'static' | null
  url: string | null
  note: string | null // what's happening right now
  error: string | null // why it stopped, in plain words
  errors: string[] // recent error lines (terminal and page)
  log: string[] // the last lines of output
  node: { source: 'system' | 'oneroof'; version?: string } | null
}

const MAX_LOG = 200

// ───── One running preview ─────

class Run {
  state: PreviewState
  child: ChildProcess | null = null
  server: Server | null = null
  watcher: FSWatcher | null = null
  clients = new Set<ServerResponse>()
  stopped = false

  constructor(folder: string) {
    this.state = {
      folder,
      name: basename(folder),
      status: 'idle',
      mode: null,
      url: null,
      note: null,
      error: null,
      errors: [],
      log: [],
      node: null
    }
  }

  set(p: Partial<PreviewState>): void {
    this.state = { ...this.state, ...p }
    publish()
  }

  line(text: string): void {
    const clean = stripAnsi(text)
    for (const l of clean.split(/\r?\n/)) {
      if (!l.trim()) continue
      this.state.log.push(l)
      if (this.state.log.length > MAX_LOG) this.state.log.shift()
      if (ERROR_LINE.test(l) && !NOISE.test(l)) this.error(l.trim())
    }
    publishSoon()
  }

  error(l: string): void {
    const e = this.state.errors
    if (e[e.length - 1] === l) return
    e.push(l.slice(0, 500))
    if (e.length > 20) e.shift()
  }

  async start(): Promise<void> {
    this.stopped = false
    this.set({
      status: 'starting',
      url: null,
      error: null,
      errors: [],
      note: 'Looking at the project…'
    })
    const plan = planFor(this.state.folder)
    if ('error' in plan) return this.set({ status: 'error', error: plan.error, note: null })
    this.set({ mode: plan.mode })
    if (plan.mode === 'static') return this.startStatic(plan.root)

    const node = findNode()
    if (!node) {
      return this.set({
        status: 'needs-node',
        note: null,
        error: 'This project needs Node.js to run, and it isn’t on this computer yet.'
      })
    }
    this.set({ node: { source: node.source, version: node.version } })
    await this.startNode(node, plan.mode)
  }

  async startNode(node: NodeRuntime, mode: 'dev' | 'start'): Promise<void> {
    const folder = this.state.folder
    // First run: the packages it needs
    if (!existsSync(join(folder, 'node_modules'))) {
      this.set({
        status: 'installing',
        note: 'Installing the project’s packages (first time only)…'
      })
      const ok = await this.npm(node, ['install', '--no-fund', '--no-audit'])
      if (this.stopped) return
      if (!ok) {
        return this.set({
          status: 'error',
          note: null,
          error: `Installing packages failed. ${this.lastError() ?? 'See the output below.'}`
        })
      }
    }

    const port = await freePort()
    this.set({
      status: 'starting',
      note: `Starting ${mode === 'dev' ? 'the dev server' : 'the app'}…`
    })
    // Only this computer may connect: a server open to the network makes
    // Windows Firewall stop and ask, the first time for each new program
    const script = readScript(folder, mode)
    const extra: string[] = []
    if (/\bvite\b/.test(script) && !/--host\b/.test(script)) extra.push('--host', '127.0.0.1')
    else if (/\bnext\s+dev\b/.test(script) && !/(-H|--hostname)\b/.test(script))
      extra.push('--hostname', '127.0.0.1')
    // Vite + JSX: mark each tag with its file and line, for Point and change
    const labels = mode === 'dev' ? sourceLabelsConfig(folder, script) : null
    if (labels) extra.push('--config', labels)
    const child = spawn(
      node.node,
      [node.npmCli, 'run', mode, ...(extra.length ? ['--', ...extra] : [])],
      {
        cwd: folder,
        env: envFor(node, {
          PORT: String(port),
          HOST: '127.0.0.1', // read by many servers (Create React App, Nuxt, Astro…)
          BROWSER: 'none',
          FORCE_COLOR: '0'
        }),
        windowsHide: true,
        detached: process.platform !== 'win32' // so the whole group can be stopped
      }
    )
    this.child = child
    let found: string | null = null
    const onOut = (d: Buffer): void => {
      const text = d.toString()
      this.line(text)
      if (!found) {
        const url = findUrl(text)
        if (url) found = url
      }
    }
    child.stdout?.on('data', onOut)
    child.stderr?.on('data', onOut)
    child.on('error', (err) => this.set({ status: 'error', note: null, error: err.message }))
    child.on('close', async (code) => {
      this.child = null
      if (this.stopped) return
      // Already running elsewhere (say, your own npm run dev)? Show that one
      if (this.state.status !== 'running') {
        const other = runningElsewhere(this.state.log.slice(-40).join('\n'))
        if (other && (await answers(other))) {
          this.line(`This project is already running at ${other}, so oneroof shows that one.`)
          return this.ready(other)
        }
      }
      // Didn't start with source labels? Run it the normal way instead
      if (labels && this.state.status !== 'running') {
        sourceLabelsFailed(folder)
        this.line('oneroof starts the project again without source labels.')
        return this.startNode(node, mode)
      }
      if (this.state.status === 'running') {
        this.set({
          status: 'stopped',
          note: null,
          error: `The project stopped (exit code ${code}).`
        })
      } else {
        this.set({
          status: 'error',
          note: null,
          error: `The project stopped before it was ready. ${this.lastError() ?? ''}`.trim()
        })
      }
    })

    // Ready when it prints its address, or when the port we gave it answers
    const until = Date.now() + 120_000
    while (Date.now() < until && !this.stopped && this.child === child) {
      if (found && (await answers(found))) return this.ready(found)
      if (await answers(`http://localhost:${port}`)) return this.ready(`http://localhost:${port}`)
      await sleep(500)
    }
    if (!this.stopped && this.child === child) {
      this.set({
        status: 'error',
        note: null,
        error:
          "The project is running but oneroof couldn't find its address. Check the output below."
      })
    }
  }

  readyAt = 0
  ready(url: string): void {
    this.readyAt = Date.now()
    this.set({ status: 'running', url, note: null, error: null })
  }

  npm(node: NodeRuntime, args: string[]): Promise<boolean> {
    return new Promise((done) => {
      const child = spawn(node.node, [node.npmCli, ...args], {
        cwd: this.state.folder,
        env: envFor(node),
        windowsHide: true
      })
      this.child = child
      child.stdout?.on('data', (d) => this.line(d.toString()))
      child.stderr?.on('data', (d) => this.line(d.toString()))
      child.on('error', (err) => {
        this.line(err.message)
        done(false)
      })
      child.on('close', (code) => {
        this.child = null
        done(code === 0)
      })
    })
  }

  // ── plain HTML ──
  async startStatic(root: string): Promise<void> {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.pathname === '/__oneroof/reload') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
        res.write(': hi\n\n')
        this.clients.add(res)
        req.on('close', () => this.clients.delete(res))
        return
      }
      const file = safeJoin(root, decodeURIComponent(url.pathname))
      if (!file) return void res.writeHead(403).end('Not allowed')
      let target = file
      try {
        if (statSync(target).isDirectory()) target = join(target, 'index.html')
      } catch {
        /* handled below */
      }
      if (!existsSync(target)) return void res.writeHead(404).end('Not found')
      const type = TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream'
      if (type.startsWith('text/html')) {
        const html = readFileSync(target, 'utf8')
        const withReload = html.includes('</body>')
          ? html.replace('</body>', `${RELOAD_SCRIPT}</body>`)
          : html + RELOAD_SCRIPT
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' })
        return void res.end(withReload)
      }
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' })
      createReadStream(target).pipe(res)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    this.server = server
    const port = (server.address() as { port: number }).port

    // Reload the page when a file changes
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      this.watcher = watch(root, { recursive: true }, (_e, name) => {
        if (name && /(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(String(name))) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          for (const c of this.clients) c.write('data: reload\n\n')
        }, 150)
      })
    } catch {
      /* no live reload on this system: the page still works */
    }
    this.line(`Serving ${root} at http://localhost:${port}`)
    this.ready(`http://localhost:${port}`)
  }

  lastError(): string | null {
    return this.state.errors[this.state.errors.length - 1] ?? null
  }

  stop(wait = false): void {
    this.stopped = true
    if (this.child?.pid) killTree(this.child.pid, wait)
    this.child = null
    for (const c of this.clients) c.end()
    this.clients.clear()
    this.server?.close()
    this.server = null
    this.watcher?.close()
    this.watcher = null
    this.set({ status: 'stopped', note: null })
  }
}

// ───── Helpers ─────

const stripAnsi = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
const ERROR_LINE =
  /\b(error|failed|cannot find|not found|unexpected token|exception|ERR!|ERR_[A-Z_]+)\b/i
const NOISE = /\b0 errors?\b|no errors|deprecated|warn(ing)?\b/i
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function findUrl(text: string): string | null {
  const clean = stripAnsi(text)
  const local = /Local:\s*(https?:\/\/\S+)/i.exec(clean)?.[1]
  const any =
    local ??
    /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?[^\s'")]*/i.exec(
      clean
    )?.[0]
  if (!any) return null
  return any.replace('0.0.0.0', 'localhost').replace(/[.,;]+$/, '')
}

// "Found another Vite dev process for this project at http://localhost:5174/",
// "port 3000 is already in use"…: where the copy that's already running lives
function runningElsewhere(output: string): string | null {
  const clean = stripAnsi(output)
  if (!/another .{0,40}(process|server)|already (running|in use)|EADDRINUSE/i.test(clean))
    return null
  const url = findUrl(clean)
  if (url) return url
  const port =
    /(?:port|:)\s*(\d{4,5})\b.{0,30}(?:already|in use)|EADDRINUSE.{0,40}:(\d{4,5})/i.exec(clean)
  const p = port?.[1] ?? port?.[2]
  return p ? `http://localhost:${p}` : null
}

// Does something answer at this address? (any HTTP answer counts)
function answers(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const req = httpGet(url, { timeout: 800 }, (res) => {
        res.resume()
        resolve(true)
      })
      req.on('error', () => resolve(false))
      req.on('timeout', () => {
        req.destroy()
        resolve(false)
      })
    } catch {
      resolve(false)
    }
  })
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = netServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => resolve(port))
    })
  })
}

// Stop the project and everything it started (dev servers start children).
// When oneroof is quitting, wait for it: otherwise the app can be gone before
// Windows has stopped the project, leaving a dev server running unseen.
function killTree(pid: number, wait = false): void {
  try {
    if (process.platform === 'win32') {
      const args = ['/pid', String(pid), '/T', '/F']
      if (wait) spawnSync('taskkill', args, { windowsHide: true, timeout: 5000 })
      else spawn('taskkill', args, { windowsHide: true })
    } else {
      process.kill(-pid, 'SIGTERM')
    }
  } catch {
    /* already gone */
  }
}

// A path inside the served folder, or null if it would step outside it
function safeJoin(root: string, urlPath: string): string | null {
  const target = normalize(join(root, urlPath))
  const base = resolve(root)
  return target === base || target.startsWith(base + sep) ? target : null
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
}
const RELOAD_SCRIPT =
  "<script>new EventSource('/__oneroof/reload').onmessage=function(){location.reload()}</script>"

function readScript(folder: string, mode: 'dev' | 'start'): string {
  try {
    const pkg = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
    return String(pkg?.scripts?.[mode] ?? '')
  } catch {
    return ''
  }
}

type Plan = { mode: 'dev' | 'start' } | { mode: 'static'; root: string } | { error: string }

export function planFor(folder: string): Plan {
  let pkg: {
    scripts?: Record<string, string>
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  } | null = null
  try {
    pkg = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
  } catch {
    /* no package.json */
  }
  // Desktop and phone apps open their own window; a browser preview can't show them
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies }
  const app = ['electron', '@tauri-apps/cli', 'react-native', 'expo'].find((d) => d in deps)
  if (app) {
    return {
      error: `This is a ${app === 'electron' ? 'desktop (Electron)' : app.includes('tauri') ? 'desktop (Tauri)' : 'phone'} app, so it runs in its own window, not in a browser preview.`
    }
  }
  if (pkg?.scripts?.dev) return { mode: 'dev' }
  if (pkg?.scripts?.start) return { mode: 'start' }
  if (existsSync(join(folder, 'index.html'))) return { mode: 'static', root: folder }
  for (const sub of ['public', 'dist', 'site', 'docs']) {
    if (existsSync(join(folder, sub, 'index.html')))
      return { mode: 'static', root: join(folder, sub) }
  }
  return {
    error:
      "oneroof couldn't find a way to run this folder: no dev or start script in package.json, and no index.html."
  }
}

// ───── Shown inside the quick tab ─────
// The page is drawn by oneroof in a locked-down view laid over the quick tab,
// in the spot the quick tab marks for it (its rounded preview area).

const runs = new Map<string, Run>()
let current: string | null = null // the folder being previewed
let host: BrowserWindow | null = null // the quick tab's window
let site: WebContentsView | null = null
let rect: { x: number; y: number; width: number; height: number } | null = null
let shownUrl: string | null = null
let opener: ((folder: string) => void) | null = null
let zoom = 1 // below 1: a desktop-width layout, shrunk to fit the panel
let phone = false // phone view: no scrollbars, and a fingertip instead of the arrow
let phoneCss: string | null = null // the key of the style added for phone view

// A soft round dot, like a fingertip, visible on light and dark pages
const FINGER = encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28"><circle cx="14" cy="14" r="10" fill="rgba(140,140,150,0.35)" stroke="rgba(255,255,255,0.85)" stroke-width="1.5"/></svg>'
)
const PHONE_STYLE = `
  html, body { scrollbar-width: none !important; -webkit-user-select: none; user-select: none; }
  ::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }
  *, *::before, *::after { cursor: url("data:image/svg+xml,${FINGER}") 14 14, pointer !important; }
`

// Phone view acts like a touchscreen: a mouse drag becomes a finger swipe, so
// it scrolls the page instead of selecting text, and the page sees touch
// (Chromium's own touch emulation, the one its developer tools use)
async function applyTouch(wc: Electron.WebContents): Promise<void> {
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
    await wc.debugger.sendCommand('Emulation.setTouchEmulationEnabled', {
      enabled: phone,
      maxTouchPoints: phone ? 5 : 1
    })
    await wc.debugger.sendCommand('Emulation.setEmitTouchEventsForMouse', {
      enabled: phone,
      configuration: 'mobile'
    })
  } catch {
    /* no touch emulation here: the page still works with the mouse */
  }
}

// Add or take away the phone-view style on the page that's showing
async function applyPhoneStyle(): Promise<void> {
  const wc = site?.webContents
  if (!wc || wc.isDestroyed()) return
  await applyTouch(wc)
  if (phoneCss) {
    await wc.removeInsertedCSS(phoneCss).catch(() => {})
    phoneCss = null
  }
  if (phone) phoneCss = await wc.insertCSS(PHONE_STYLE).catch(() => null)
}

const alive = (w: BrowserWindow | null): w is BrowserWindow => !!w && !w.isDestroyed()

// The quick tab registers itself, and how to bring itself up in preview mode
export function attachPreviewHost(win: BrowserWindow, open: (folder: string) => void): void {
  host = win
  opener = open
  site = null
  shownUrl = null
  holdKeys(win.webContents) // Ctrl+Alt works with the bar focused too
}

// ───── Point and change ─────

function send(channel: string, data: unknown): void {
  if (alive(host)) host.webContents.send(channel, data)
}

type ChangeResult =
  | { ok: true; request: string; summary: string; files: string[] }
  | { ok: false; request: string; error: string }

// Who makes Point and change edits: oneroof's own AI, or the person's Claude Code
type PointWith = 'oneroof' | 'claude'
const pointWithFile = (): string => join(app.getPath('userData'), 'point-with.json')
function loadPointWith(): PointWith {
  try {
    return JSON.parse(readFileSync(pointWithFile(), 'utf8')).with === 'claude'
      ? 'claude'
      : 'oneroof'
  } catch {
    return 'oneroof'
  }
}
let pointWith: PointWith | null = null
const getPointWith = (): PointWith => (pointWith ??= loadPointWith())

// oneroof's own AI makes the change; if it can't, the request is copied for another AI
async function makeChange(wc: Electron.WebContents, s: PointSelection): Promise<ChangeResult> {
  if (getPointWith() === 'claude' && s.folder) {
    try {
      askClaude(s.folder, s.request)
      const win = mainWindowRef()
      if (win) {
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
      }
      void pageNote(wc, 'Sent to Claude. Watch it work in oneroof.', true)
      return { ok: true, request: s.request, summary: 'Sent to Claude in oneroof', files: [] }
    } catch (err) {
      const why = (err as Error).message
      void pageNote(wc, `${why}.`, true)
      return { ok: false, request: s.request, error: why }
    }
  }
  void pageNote(wc, 'Making the change…', false)
  try {
    const r = await applyWithAi(s)
    void pageNote(wc, `Done: ${r.summary}`, true)
    return { ok: true, request: s.request, summary: r.summary, files: r.files }
  } catch (err) {
    copySelection(s)
    const why = (err as Error).message
    void pageNote(wc, `${why}. The request is copied: paste it into Claude or Cursor.`, true)
    return { ok: false, request: s.request, error: why }
  }
}

// Holding Ctrl+Alt (both, nothing else) starts drawing with the microphone on;
// letting go ends the recording. Seen before the page gets the keys.
let holding = false
function holdKeys(wc: Electron.WebContents): void {
  wc.on('before-input-event', (_e, input) => {
    const modifier = input.key === 'Control' || input.key === 'Alt'
    if (
      input.type === 'keyDown' &&
      modifier &&
      input.control &&
      input.alt &&
      !input.shift &&
      !input.meta
    ) {
      if (!holding && !input.isAutoRepeat) startHold()
    } else if (input.type === 'keyUp' && modifier && holding) {
      holding = false
      send('preview:hold', false) // the bar stops recording and sends the audio
    }
  })
}

function startHold(): void {
  const wc = site?.webContents
  if (!wc || !viewState()?.url || !alive(host)) return
  holding = true
  send('preview:hold', true) // the bar starts recording
  wc.focus()
  void pointAndAsk(wc, zoom, current, true).then(async (s) => {
    const result = s ? await makeChange(wc, s) : null
    send('preview:point-result', result)
  })
}

function viewState(): PreviewState | null {
  const run = current ? runs.get(current) : undefined
  return run ? run.state : null
}

function publish(): void {
  if (!alive(host)) return
  host.webContents.send('preview:state', viewState())
  place()
}
let publishTimer: ReturnType<typeof setTimeout> | null = null
function publishSoon(): void {
  if (publishTimer) return
  publishTimer = setTimeout(() => {
    publishTimer = null
    publish()
  }, 250)
}

function ensureSite(): WebContentsView | null {
  if (!alive(host)) return null
  if (site) return site
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'preview'
    }
  })
  view.setBorderRadius(14)
  view.setBackgroundColor('#ffffffff')
  view.setVisible(false)
  host.contentView.addChildView(view)
  const wc = view.webContents
  holdKeys(wc)
  // Links that leave the project open in the normal browser
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  wc.on('will-navigate', (e, url) => {
    const origin = viewState()?.url ? new URL(viewState()!.url!).origin : null
    if (origin && url.startsWith(origin)) return
    e.preventDefault()
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
  })
  // Errors in the page count too: an AI can read them with get_preview
  wc.on('console-message', (details) => {
    if (details.level !== 'error') return
    runs.get(current ?? '')?.error(`Page: ${details.message}`)
    publishSoon()
  })
  wc.on('did-finish-load', () => {
    wc.setZoomFactor(zoom)
    phoneCss = null // a new page: the old style went with the old one
    void applyPhoneStyle()
  })
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return // -3: replaced by another load
    runs.get(current ?? '')?.error(`The page didn't load (${desc}) at ${url}`)
    publishSoon()
  })
  site = view
  return view
}

// Show the page where the quick tab asked, only while it's live and visible
function place(): void {
  const s = viewState()
  const url = s?.status === 'running' ? s.url : null
  const show = !!(url && rect && alive(host) && host.isVisible())
  if (!show) {
    site?.setVisible(false)
    return
  }
  const view = ensureSite()
  if (!view) return
  view.setBounds(rect!)
  view.setVisible(true)
  if (url !== shownUrl) {
    shownUrl = url
    void view.webContents.loadURL(url!).catch(() => {})
  }
}

// Before the quick tab hides: take the page away first, so it never flashes
export function hidePreviewView(): void {
  site?.setVisible(false)
}

export async function openPreview(folder: string): Promise<PreviewState> {
  const dir = resolve(folder)
  if (!isPickedFolder(dir)) throw new Error('oneroof can only preview a project folder you picked')
  if (current && current !== dir) {
    runs.get(current)?.stop()
    shownUrl = null
  }
  current = dir
  let run = runs.get(dir)
  if (!run) {
    run = new Run(dir)
    runs.set(dir, run)
  }
  opener?.(dir)
  if (!['running', 'starting', 'installing', 'installing-node'].includes(run.state.status)) {
    void run.start()
  }
  publish()
  return run.state
}

// Starting up (or just started): a system prompt can pop up now, like Windows
// asking about the network, and taking focus shouldn't close the quick tab
export function previewSettling(): boolean {
  const run = current ? runs.get(current) : undefined
  if (!run) return false
  const s = run.state.status
  return (
    ['installing-node', 'installing', 'starting'].includes(s) ||
    (s === 'running' && Date.now() - run.readyAt < 6000)
  )
}

export function previewState(folder?: string): PreviewState | null {
  const key = folder ? resolve(folder) : current
  return key ? (runs.get(key)?.state ?? null) : null
}

// Wait until a preview is ready, failed, or needs something from the user
export async function waitForPreview(folder: string, ms: number): Promise<PreviewState | null> {
  const until = Date.now() + ms
  for (;;) {
    const s = previewState(folder)
    if (!s || !['starting', 'installing', 'installing-node', 'idle'].includes(s.status)) return s
    if (Date.now() > until) return s
    await sleep(500)
  }
}

export function registerPreviewIpc(): void {
  ipcMain.handle('preview:open', (_e, folder: unknown) => openPreview(String(folder)))
  ipcMain.handle('preview:get', () => viewState())
  // Where the quick tab wants the page (null: not now)
  ipcMain.on('preview:rect', (e, r: unknown) => {
    if (!alive(host) || e.sender !== host.webContents) return
    const ok =
      r &&
      typeof r === 'object' &&
      ['x', 'y', 'width', 'height'].every(
        (k) => typeof (r as Record<string, unknown>)[k] === 'number'
      )
    rect = ok
      ? (Object.fromEntries(
          ['x', 'y', 'width', 'height'].map((k) => [
            k,
            Math.max(0, Math.round((r as Record<string, number>)[k]))
          ])
        ) as typeof rect)
      : null
    place()
  })
  // Desktop view in a small panel: lay the page out wide, then shrink it
  ipcMain.on('preview:zoom', (e, f: unknown) => {
    if (!alive(host) || e.sender !== host.webContents || typeof f !== 'number') return
    zoom = Math.max(0.25, Math.min(1, f))
    site?.webContents.setZoomFactor(zoom)
  })
  ipcMain.on('preview:phone', (e, on: unknown) => {
    if (!alive(host) || e.sender !== host.webContents) return
    if (phone === (on === true)) return
    phone = on === true
    void applyPhoneStyle()
  })
  // Point and change: draw on the preview, say what should change
  ipcMain.handle('preview:point', async (e) => {
    if (!alive(host) || e.sender !== host.webContents) return null
    const wc = site?.webContents
    if (!wc || !viewState()?.url) throw new Error('Start the preview first')
    wc.focus()
    const s = await pointAndAsk(wc, zoom, current)
    return s ? makeChange(wc, s) : null
  })

  // The same while holding Ctrl+Alt: the bar records what's said, the page draws
  ipcMain.handle('preview:hold-audio', async (e, audio: unknown, mime: unknown) => {
    if (!alive(host) || e.sender !== host.webContents) return
    const wc = site?.webContents
    if (!wc) return
    const bytes = audio instanceof Uint8Array ? audio : null
    let text = ''
    let problem = ''
    if (bytes && bytes.length > 2000) {
      void pageCall(wc, 'transcribing()')
      try {
        text = await transcribe(bytes, String(mime ?? 'audio/webm'))
      } catch (err) {
        problem = (err as Error).message
      }
    }
    const said = await pageCall(wc, `submit(${JSON.stringify(text)})`)
    if (said === 'no-circle') {
      await cancelPoint()
      send('preview:point-result', {
        ok: false,
        request: text,
        error: 'Draw around something while you hold Ctrl+Alt'
      })
    } else if (problem && said === 'typing') {
      send('preview:point-result', { ok: false, request: '', error: `${problem}. Type it instead` })
    }
  })
  ipcMain.handle('preview:point-undo', (e) => {
    if (!alive(host) || e.sender !== host.webContents) return []
    // The dev server notices the restored files and refreshes the page itself,
    // like it does for the change. A forced reload on top raced it (white page).
    return undoLast()
  })
  ipcMain.handle('preview:point-can-undo', () => canUndo())
  ipcMain.handle('preview:point-with', (_e, next: unknown) => {
    if (next === 'oneroof' || next === 'claude') {
      pointWith = next
      writeJsonAtomic(pointWithFile(), { with: next })
    }
    return getPointWith()
  })
  ipcMain.on('preview:point-cancel', (e) => {
    if (!alive(host) || e.sender !== host.webContents) return
    void cancelPoint()
  })

  ipcMain.on('preview:action', (e, a: { type?: unknown }) => {
    if (!alive(host) || e.sender !== host.webContents) return
    const run = current ? runs.get(current) : undefined
    switch (a?.type) {
      case 'reload':
        site?.webContents.reloadIgnoringCache()
        break
      case 'open-external':
        if (run?.state.url) void shell.openExternal(run.state.url)
        break
      case 'restart':
        if (run) {
          run.stop()
          shownUrl = null
          void run.start()
        }
        break
      case 'stop':
        run?.stop()
        shownUrl = null
        break
      case 'install-node':
        if (run) {
          run.set({ status: 'installing-node', error: null, note: 'Getting Node.js ready…' })
          installNode((text) => run.set({ note: text }))
            .then(() => run.start())
            .catch((err: Error) =>
              run.set({
                status: 'needs-node',
                note: null,
                error: `Couldn't install Node.js: ${err.message}`
              })
            )
        }
        break
    }
  })
  app.on('will-quit', () => {
    for (const r of runs.values()) r.stop(true)
  })
}
