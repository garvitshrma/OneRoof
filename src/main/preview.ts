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
import { app, BrowserWindow, ipcMain, shell, webContents, WebContentsView } from 'electron'
import { spawn, spawnSync, type ChildProcess } from 'child_process'
import { createReadStream, existsSync, readFileSync, statSync, watch, type FSWatcher } from 'fs'
import { createServer, get as httpGet, type Server, type ServerResponse } from 'http'
import { createServer as netServer } from 'net'
import { basename, extname, join, normalize, relative, resolve, sep } from 'path'
import { isPickedFolder } from './folders'
import { sourceLabelsConfig, sourceLabelsFailed } from './source-labels'
import { findBackend, findWebsite } from './scan'
import { BackendRun, pickPort, preferredPort, type BackendView } from './backend-run'
import { installPython } from './python-runtime'
import { detectFrontend } from './wiring'
import { envFor, findNode, installNode, type NodeRuntime } from './runtime'
import { askClaude, claudeSettled, sendToClaude } from './claude-panel'
import { diagnosePreview, type PreviewDiagnosis } from './preview-rules'
import { setSecret } from './secrets'
import { mainWindowRef } from './quick'
import { writeJsonAtomic } from './storage'

// localhost, 127.0.0.1 or [::1], any port: a dev server on this computer
const LOCAL_ADDRESS = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i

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
  mode: 'dev' | 'start' | 'static' | 'desktop' | null
  url: string | null
  note: string | null // what's happening right now
  error: string | null // why it stopped, in plain words
  errors: string[] // recent error lines (terminal and page)
  log: string[] // the last lines of output
  node: { source: 'system' | 'oneroof'; version?: string } | null
  diagnosis: PreviewDiagnosis | null // what went wrong in plain words, and a fix
  backend: BackendView | null // the project's backend, running next to the site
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
  // Where the site itself lives: the project folder, or its website folder
  // (like bitefy-frontend) when the website has a folder of its own
  appDir: string
  // The backend (Django, Flask, FastAPI, a Node server), when the project has one
  backend: BackendRun | null = null
  backendUrl: string | null = null

  constructor(folder: string) {
    this.appDir = folder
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
      node: null,
      diagnosis: null,
      backend: null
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
    // Look again when something went wrong or came right
    if (WORTH_A_LOOK.test(clean)) this.diagnose()
    publishSoon()
  }

  error(l: string): void {
    const e = this.state.errors
    if (e[e.length - 1] === l) return
    e.push(l.slice(0, 500))
    if (e.length > 20) e.shift()
    if (l.startsWith('Page: ')) this.diagnose()
  }

  // The preview doctor: the output plus the page's own errors
  diagnose(): void {
    const page = this.state.errors.filter((e) => e.startsWith('Page: '))
    this.state.diagnosis = diagnosePreview([...this.state.log, ...page.slice(-3)], this.appDir)
  }

  async start(): Promise<void> {
    this.stopped = false
    // Each start is read on its own: old errors must not come back
    this.state.log = []
    this.set({
      status: 'starting',
      url: null,
      error: null,
      errors: [],
      diagnosis: null,
      note: 'Looking at the project…'
    })
    const plan = planFor(this.state.folder)
    await this.startBackend(plan)
    if ('error' in plan) {
      // Only a backend (Django templates, Flask pages, an API): show it instead
      if (this.backend) return this.showBackendAsSite()
      return this.set({ status: 'error', error: plan.error, note: null })
    }
    this.appDir = plan.dir
    this.set({ mode: plan.mode })
    if (plan.dir !== this.state.folder)
      this.line(`The website is in ${basename(plan.dir)}/, so it runs from there.`)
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
    if (plan.mode === 'desktop') return this.startDesktop(node, plan.script)
    await this.startNode(node, plan.mode)
  }

  // A desktop app (Electron, Tauri): its own window opens; here go its output,
  // its status and the doctor
  async startDesktop(node: NodeRuntime, script: 'dev' | 'start'): Promise<void> {
    const folder = this.appDir
    if (!existsSync(join(folder, 'node_modules'))) {
      this.set({ status: 'installing', note: 'Installing the app’s packages (first time only)…' })
      const ok = await this.npm(node, ['install', '--no-fund', '--no-audit'])
      if (this.stopped) return
      if (!ok) {
        this.diagnose()
        return this.set({
          status: 'error',
          note: null,
          error: `Installing packages failed. ${this.lastError() ?? 'See the output below.'}`
        })
      }
    }
    this.set({ status: 'starting', note: 'Opening your app in its own window…' })
    const env = envFor(node, { FORCE_COLOR: '0', BROWSER: 'none' })
    delete env.ELECTRON_RUN_AS_NODE // the app must start as an app, not as plain Node
    const child = spawn(node.node, [node.npmCli, 'run', script], {
      cwd: folder,
      env,
      windowsHide: true,
      detached: process.platform !== 'win32'
    })
    this.child = child
    const onOut = (d: Buffer): void => this.line(d.toString())
    child.stdout?.on('data', onOut)
    child.stderr?.on('data', onOut)
    child.on('error', (err) => this.set({ status: 'error', note: null, error: err.message }))
    child.on('close', (code) => {
      if (this.child !== child) return
      this.child = null
      if (this.stopped) return
      this.diagnose()
      if (this.state.status === 'running') {
        // Closing the app's window ends it: that's not a failure
        this.set({
          status: 'stopped',
          note: null,
          error: code === 0 ? null : `The app stopped (exit code ${code}).`
        })
      } else {
        this.set({
          status: 'error',
          note: null,
          error: `The app stopped before it opened. ${this.lastError() ?? ''}`.trim()
        })
      }
    })
    // Still going after a few seconds: its window is up (or about to be)
    await sleep(4000)
    if (this.child === child && !this.stopped)
      this.set({ status: 'running', note: null, url: null })
  }

  // The backend starts next to the website; the website is told where it is
  async startBackend(plan: Plan): Promise<void> {
    this.backend?.stop()
    this.backend = null
    this.backendUrl = null
    if (!('error' in plan) && plan.mode === 'desktop') {
      this.state.backend = null
      return // a desktop app runs its own parts
    }
    const folder = this.state.folder
    const siteDir = 'error' in plan ? null : relative(folder, plan.dir).split(sep).join('/')
    const info = findBackend(folder, siteDir)
    if (!info) {
      this.state.backend = null
      return
    }
    const b = new BackendRun(
      join(folder, info.rootDir),
      folder,
      info,
      () => {
        if (this.backend !== b) return
        this.state.backend = { ...b.view }
        if (b.view.status === 'error') this.diagnose()
        publishSoon()
      },
      (text) => {
        if (this.backend !== b) return
        // Its lines go in the same output, marked, so the doctor reads them too
        this.line(
          text
            .split(/\r?\n/)
            .filter((l) => l.trim())
            .map((l) => `backend │ ${l}`)
            .join('\n')
        )
      }
    )
    this.backend = b
    this.state.backend = { ...b.view }
    const port = await pickPort(preferredPort(info))
    this.backendUrl = `http://127.0.0.1:${port}`
    this.line(
      `The ${info.framework} backend in ${info.rootDir || 'the project folder'} runs at ${this.backendUrl}.`
    )
    void b.start(port)
  }

  // A project that is only a backend: its pages are the preview
  async showBackendAsSite(): Promise<void> {
    const b = this.backend
    if (!b) return
    this.set({ mode: 'start', note: `Starting the ${b.info.framework} backend…` })
    const until = Date.now() + 10 * 60_000 // installing packages can take a while
    while (Date.now() < until && !this.stopped && this.backend === b) {
      const v = b.view
      if (v.status === 'running' && v.url) return this.ready(v.url)
      if (['error', 'needs-python', 'needs-node', 'stopped'].includes(v.status)) {
        this.diagnose()
        return this.set({ status: 'error', note: null, error: v.error ?? 'The backend stopped.' })
      }
      if (v.note && v.note !== this.state.note) this.set({ note: v.note })
      await sleep(500)
    }
  }

  async startNode(node: NodeRuntime, mode: 'dev' | 'start'): Promise<void> {
    const folder = this.appDir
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

    // Create React App and Next.js: their usual port 3000 when it's free, since
    // Google sign-in and CORS settings usually list localhost:3000
    const fw = detectFrontend(folder).framework
    const port =
      fw === 'Create React App' || fw === 'Next.js' ? await pickPort(3000) : await freePort()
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
          ...this.backendEnv(folder),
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
      // An old run that was stopped on purpose (say, to install a package):
      // its ending is not this run failing
      if (this.child !== child) return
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
        cwd: this.appDir,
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

  // Where the backend is, under the name the website's framework reads
  // (VITE_API_URL, REACT_APP_API_URL, NEXT_PUBLIC_API_URL…), unless the
  // project's own .env already says
  backendEnv(siteDir: string): Record<string, string> {
    if (!this.backendUrl) return {}
    const env: Record<string, string> = { ONEROOF_BACKEND_URL: this.backendUrl }
    const key = detectFrontend(siteDir).envKey
    if (key) {
      let own = ''
      for (const f of ['.env', '.env.local', '.env.development', '.env.development.local']) {
        try {
          own += readFileSync(join(siteDir, f), 'utf8')
        } catch {
          /* no such file */
        }
      }
      if (!new RegExp(`^\\s*${key}\\s*=`, 'm').test(own)) env[key] = this.backendUrl
    }
    return env
  }

  lastError(): string | null {
    return this.state.errors[this.state.errors.length - 1] ?? null
  }

  stop(wait = false): void {
    this.stopped = true
    this.backend?.stop(wait)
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
const WORTH_A_LOOK =
  /error|failed|cannot|can't|not found|not recognized|in use|ERESOLVE|hmr update|page reload|ready in|compiled/i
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

type Plan =
  | { mode: 'dev' | 'start'; dir: string }
  | { mode: 'desktop'; dir: string; script: 'dev' | 'start' }
  | { mode: 'static'; root: string; dir: string }
  | { error: string }

// How to run a project: from its top, or else from its website's own folder
export function planFor(folder: string): Plan {
  const top = planAt(folder)
  if (!('error' in top) || top.error.startsWith('This is a')) return top
  const site = findWebsite(folder)
  if (site?.rootDir) {
    const inner = planAt(join(folder, site.rootDir))
    if (!('error' in inner)) return inner
  }
  return top
}

function planAt(folder: string): Plan {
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
  // Desktop apps open their own window: oneroof runs them and shows their output
  const desktop = ['electron', 'electron-vite', '@tauri-apps/cli'].find((d) => d in deps)
  if (desktop) {
    const script = pkg?.scripts?.dev ? 'dev' : pkg?.scripts?.start ? 'start' : null
    if (!script)
      return {
        error:
          "This desktop app has no dev or start script in package.json, so oneroof doesn't know how to run it."
      }
    return { mode: 'desktop', dir: folder, script }
  }
  // Phone apps run on a phone or an emulator: not here (yet)
  const phone = ['react-native', 'expo'].find((d) => d in deps)
  if (phone) {
    return {
      error:
        'This is a phone app, so it runs on a phone or an emulator, not in oneroof yet. Use Expo Go or Android Studio for now.'
    }
  }
  if (pkg?.scripts?.dev) return { mode: 'dev', dir: folder }
  if (pkg?.scripts?.start) return { mode: 'start', dir: folder }
  if (existsSync(join(folder, 'index.html'))) return { mode: 'static', root: folder, dir: folder }
  for (const sub of ['public', 'dist', 'site', 'docs']) {
    if (existsSync(join(folder, sub, 'index.html')))
      return { mode: 'static', root: join(folder, sub), dir: folder }
  }
  return {
    error:
      "oneroof couldn't find a website to run here: no dev or start script in package.json, no index.html, and no folder with a website in it."
  }
}

// ───── Shown inside the quick tab ─────
// The page is drawn by oneroof in a locked-down view laid over a window, in the
// spot that window marks for it: the quick tab's rounded preview area, or the
// Site view in oneroof's main window. One page at a time; it goes to whichever
// of the two last asked for it.

const runs = new Map<string, Run>()
let current: string | null = null // the folder being previewed
let host: BrowserWindow | null = null // the window showing the page right now
let quickHost: BrowserWindow | null = null // the quick tab's window
let site: WebContentsView | null = null
let rect: { x: number; y: number; width: number; height: number } | null = null
let shownUrl: string | null = null
let pageUrl: string | null = null // the page showing now (the person may have clicked around)
// The main window's Site view draws the page itself, in a <webview> that is part
// of its layout (so panels, menus and hover labels go over it as usual). While
// it's showing, it's the page everything works on; otherwise the quick tab's.
let inApp: Electron.WebContents | null = null
let inAppOn = false
const wired = new WeakSet<Electron.WebContents>()
function pageWc(): Electron.WebContents | null {
  if (inAppOn && inApp && !inApp.isDestroyed()) return inApp
  const wc = site?.webContents
  return wc && !wc.isDestroyed() ? wc : null
}
// Where point and change results go: the window whose page is in use
function pageHost(): BrowserWindow | null {
  if (inAppOn && inApp && !inApp.isDestroyed()) return mainWindowRef()
  return alive(host) ? host : null
}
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
  const wc = pageWc()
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
  quickHost = win
  opener = open
  holdKeys(win.webContents) // Ctrl+Alt works with the bar focused too
  if (!alive(host)) {
    host = win
    site = null
    shownUrl = null
  }
}

// The main window may show a project's page in a <webview> (its Site view), and
// nothing else: locked down, in the preview's own storage, local addresses only
export function guardWebviews(win: BrowserWindow): void {
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload
    prefs.nodeIntegration = false
    prefs.nodeIntegrationInSubFrames = false
    prefs.contextIsolation = true
    prefs.sandbox = true
    prefs.webSecurity = true
    params.partition = 'preview'
    if (!LOCAL_ADDRESS.test(params.src ?? '')) e.preventDefault()
  })
}

// The windows allowed to show and steer the preview: the quick tab and the main window
function trusted(e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  const main = mainWindowRef()
  return (
    (alive(quickHost) && e.sender === quickHost.webContents) ||
    (!!main && e.sender === main.webContents)
  )
}

// Move the page to the window that asked for it
function hostTo(win: BrowserWindow): void {
  if (host === win) return
  if (site && alive(host)) {
    try {
      host.contentView.removeChildView(site)
    } catch {
      /* it was never added */
    }
  }
  host = win
  if (site) {
    site.setVisible(false)
    win.contentView.addChildView(site)
  }
}

// ───── Point and change ─────

function send(channel: string, data: unknown): void {
  pageHost()?.webContents.send(channel, data)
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
    // Claude works in the project folder, out of sight: the person stays on the
    // preview and watches the bubble. The Claude panel opens behind, in oneroof.
    const project = current ?? s.folder
    try {
      askClaude(project, s.request, s.folder)
      void pageNote(wc, 'Claude is on it…', false)
      void claudeSettled(project).then((how) => {
        if (wc.isDestroyed()) return
        void pageNote(
          wc,
          how === 'done'
            ? 'Claude is done. Have a look.'
            : how === 'needs-you'
              ? 'Claude is asking you something. Open oneroof to answer.'
              : how === 'stopped'
                ? 'Claude stopped. Open oneroof to see why.'
                : 'Claude is still working. Open oneroof to follow along.',
          true
        )
      })
      return { ok: true, request: s.request, summary: 'Sent to Claude in oneroof', files: [] }
    } catch (err) {
      const why = (err as Error).message
      void pageNote(wc, `${why}.`, true)
      return { ok: false, request: s.request, error: why }
    }
  }
  void pageNote(wc, 'Making the change…', false)
  try {
    const run = current ? runs.get(current) : undefined
    const before = new Set(run?.state.errors ?? [])
    const r = await applyWithAi(s)
    // If the change broke the file (the dev server can't read it any more), put it
    // back at once: a broken site is worse than no change
    const broke = await brokeTheBuild(run, before, r.files)
    if (broke) {
      undoLast()
      const why = `That change broke ${broke}, so oneroof put it back. Try again, or describe it differently`
      void pageNote(wc, `${why}.`, true)
      return { ok: false, request: s.request, error: why }
    }
    void pageNote(wc, `Done: ${r.summary}`, true)
    return { ok: true, request: s.request, summary: r.summary, files: r.files }
  } catch (err) {
    copySelection(s)
    const why = (err as Error).message
    void pageNote(wc, `${why}. The request is copied: paste it into Claude or Cursor.`, true)
    return { ok: false, request: s.request, error: why }
  }
}

// After a change: did the dev server start reporting that a changed file can't
// be read (a syntax error)? Watches for a few seconds; the file's name, or null.
const PARSE_ERROR =
  /transform failed|parse_error|syntaxerror|unterminated|unexpected token|failed to parse|expected .* but found/i
async function brokeTheBuild(
  run: Run | undefined,
  before: Set<string>,
  files: string[]
): Promise<string | null> {
  if (!run || !files.length) return null
  const names = files.map((f) => f.split('/').pop()!.toLowerCase())
  for (let waited = 0; waited < 3000; waited += 250) {
    await new Promise((r) => setTimeout(r, 250))
    const fresh = run.state.errors.filter((e) => !before.has(e) && PARSE_ERROR.test(e))
    const hit = names.find((n) => fresh.some((e) => e.toLowerCase().includes(n)))
    if (hit) return files.find((f) => f.toLowerCase().endsWith(hit)) ?? hit
    // Some dev servers name the file on another line: any new parse error counts
    if (fresh.length && waited >= 1500) return files[0]
  }
  return null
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
  const wc = pageWc()
  if (!wc || !viewState()?.url || !pageHost()) return
  holding = true
  send('preview:hold', true) // the bar starts recording
  wc.focus()
  void pointAndAsk(wc, wc.getZoomFactor(), siteDir(), true).then(async (s) => {
    const result = s ? await makeChange(wc, s) : null
    send('preview:point-result', result)
  })
}

// The folder the running site comes from (its website folder when it has one):
// what Point and change edits and source labels point into
function siteDir(): string | null {
  const run = current ? runs.get(current) : undefined
  return run ? run.appDir : current
}

function viewState(): PreviewState | null {
  const run = current ? runs.get(current) : undefined
  return run ? run.state : null
}

function publish(): void {
  // Both windows follow the preview's state (only one shows the page)
  const state = viewState()
  for (const w of [quickHost, mainWindowRef()]) {
    if (alive(w)) w.webContents.send('preview:state', state)
  }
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

// How a page showing the project behaves: keys, links, errors, where it is
function wire(wc: Electron.WebContents): void {
  if (wired.has(wc)) return
  wired.add(wc)
  holdKeys(wc)
  // Links that leave the project open in the normal browser
  wc.setWindowOpenHandler(({ url }) => {
    // Links to the project itself, or to another server on this computer, stay out of the browser
    if (/^https?:\/\//.test(url) && !LOCAL_ADDRESS.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  wc.on('will-navigate', (e, url) => {
    const origin = viewState()?.url ? new URL(viewState()!.url!).origin : null
    if (origin && url.startsWith(origin)) return
    e.preventDefault()
    // An address on this computer is another project's dev server: usually the
    // page shown before a switch, reloading itself as its server stops or
    // restarts. It never goes to the browser (that opened tabs by surprise).
    if (LOCAL_ADDRESS.test(url)) return
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
  })
  // Errors in the page count too: an AI can read them with get_preview
  wc.on('console-message', (details) => {
    if (details.level !== 'error') return
    runs.get(current ?? '')?.error(`Page: ${details.message}`)
    publishSoon()
  })
  // Where the page is now, for the address bar in the Site view and the quick tab
  const moved = (url: string): void => {
    pageUrl = url
    for (const w of [quickHost, mainWindowRef()]) {
      if (alive(w)) w.webContents.send('preview:page', url)
    }
  }
  wc.on('did-navigate', (_e, url) => moved(url))
  wc.on('did-navigate-in-page', (_e, url, isMain) => isMain && moved(url))
  wc.on('did-finish-load', () => {
    if (wc === site?.webContents) wc.setZoomFactor(zoom) // the Site view sets its own
    phoneCss = null // a new page: the old style went with the old one
    void applyPhoneStyle()
  })
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return // -3: replaced by another load
    runs.get(current ?? '')?.error(`The page didn't load (${desc}) at ${url}`)
    publishSoon()
  })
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
  wire(view.webContents)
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
// (only when the page is in the quick tab; the main window's Site view keeps it)
export function hidePreviewView(): void {
  if (host === quickHost) site?.setVisible(false)
}

// quiet: the main window's Site view asked, so the quick tab doesn't pop up
export async function openPreview(folder: string, quiet = false): Promise<PreviewState> {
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
  if (!quiet) {
    // Someone working in oneroof's main window sees the site there (its Site
    // view); otherwise the quick tab opens with it
    const main = mainWindowRef()
    if (main && main.isVisible() && !main.isMinimized() && main.isFocused()) {
      main.webContents.send('preview:show-here', { folder: dir })
    } else opener?.(dir)
  }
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

// The preview doctor's Fix button: do what it says, then start the preview again
async function fixPreview(run: Run, value: unknown): Promise<{ ok: boolean; message: string }> {
  const fix = run.state.diagnosis?.fix
  if (!fix) return { ok: false, message: 'Nothing to fix right now.' }
  const folder = run.appDir // keys and packages belong to the site's own folder
  const again = (): void => {
    run.stop()
    shownUrl = null
    void run.start()
  }
  switch (fix.kind) {
    case 'install-package':
    case 'npm-rebuild':
    case 'npm-install': {
      const node = findNode()
      if (!node) {
        run.set({ status: 'needs-node', note: null, error: 'Installing packages needs Node.js.' })
        return { ok: false, message: 'Node.js is needed first.' }
      }
      run.stop()
      shownUrl = null
      run.stopped = false
      const what = fix.kind === 'npm-install' ? 'the packages' : fix.name
      run.set({
        status: 'installing',
        url: null,
        error: null,
        diagnosis: null,
        note: `Installing ${what}…`
      })
      const args =
        fix.kind === 'install-package'
          ? ['install', fix.dev ? '--save-dev' : '--save', fix.name, '--no-fund', '--no-audit']
          : fix.kind === 'npm-rebuild'
            ? ['rebuild', fix.name, '--foreground-scripts'] // its download again, with its progress shown
            : ['install', ...(fix.legacy ? ['--legacy-peer-deps'] : []), '--no-fund', '--no-audit']
      // npm 12 doesn't run packages' install scripts unless the project allows
      // them. The button is the person allowing this one package: npm writes
      // that into package.json (older npm has no such command; that's fine)
      if (fix.kind === 'npm-rebuild') {
        run.line(`Allowing ${fix.name}'s install step (npm approve-scripts ${fix.name})…`)
        await run.npm(node, ['approve-scripts', fix.name])
      }
      const ok = await run.npm(node, args)
      if (run.stopped) return { ok: false, message: 'Stopped.' }
      if (!ok) {
        run.diagnose()
        run.set({
          status: 'error',
          note: null,
          error: `Installing ${what} failed. ${run.lastError() ?? 'See the output below.'}`
        })
        return { ok: false, message: `Installing ${what} failed.` }
      }
      // Electron's download "succeeded" but its program still isn't there: keep its
      // output on screen instead of starting again into the same error
      if (
        fix.kind === 'npm-rebuild' &&
        fix.name === 'electron' &&
        !existsSync(join(folder, 'node_modules', 'electron', 'path.txt'))
      ) {
        run.set({
          status: 'error',
          note: null,
          diagnosis: null,
          error: "Electron's download still didn't finish. Its own words are in the output below."
        })
        return { ok: false, message: "Electron's download still didn't finish. See the output." }
      }
      void run.start()
      return { ok: true, message: `Installed ${what}. Starting again…` }
    }
    case 'pip-install': {
      const b = run.backend
      if (!b) return { ok: false, message: 'This project has no Python backend running.' }
      run.set({ note: `Installing ${fix.name}…`, diagnosis: null })
      const ok = await b.addPythonPackage(fix.name)
      if (!ok) {
        run.diagnose()
        publishSoon()
        return { ok: false, message: `Installing ${fix.name} failed. See the output.` }
      }
      again()
      return { ok: true, message: `Installed ${fix.name}. Starting again…` }
    }
    case 'ask-key': {
      const v = typeof value === 'string' ? value.trim() : ''
      if (!v) return { ok: false, message: `Paste the value of ${fix.name} first.` }
      // the .env file (the backend's own for its keys), which never goes to GitHub
      setSecret(fix.backend && run.backend ? run.backend.dir : folder, fix.name, v)
      again()
      return { ok: true, message: `Saved ${fix.name}. Starting again…` }
    }
    case 'ask-claude': {
      try {
        // Claude works in the whole project; say where the site is
        const inner =
          folder !== run.state.folder ? ` (The site is in the ${basename(folder)} folder.)` : ''
        sendToClaude(run.state.folder, fix.prompt + inner)
      } catch (err) {
        return { ok: false, message: (err as Error).message }
      }
      const win = mainWindowRef()
      if (win) {
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
      }
      return { ok: true, message: 'Sent to Claude. Watch it fix this in oneroof.' }
    }
  }
}

export function registerPreviewIpc(): void {
  ipcMain.handle('preview:fix', (e, value: unknown) => {
    if (!trusted(e)) return { ok: false, message: 'Not allowed' }
    const run = current ? runs.get(current) : undefined
    return run ? fixPreview(run, value) : { ok: false, message: 'No preview is open.' }
  })
  ipcMain.handle('preview:open', (e, folder: unknown) =>
    openPreview(String(folder), e.sender === mainWindowRef()?.webContents)
  )
  ipcMain.handle('preview:get', () => viewState())
  ipcMain.handle('preview:page', () => pageUrl)
  // The Site view's <webview>: its page is the one in use while it shows (null: gone)
  ipcMain.on('preview:in-app', (e, id: unknown) => {
    const main = mainWindowRef()
    if (!main || e.sender !== main.webContents) return
    if (typeof id !== 'number') {
      inAppOn = false
      return
    }
    const wc = webContents.fromId(id)
    if (!wc || wc.getType() !== 'webview' || wc.hostWebContents !== main.webContents) return
    wire(wc)
    inApp = wc
    inAppOn = true
    void applyPhoneStyle()
  })
  // The address bar: a page of the project (a path like /about, or its full
  // address). Anywhere else on the web opens in the normal browser.
  ipcMain.handle('preview:go', (e, text: unknown) => {
    if (!trusted(e)) return { ok: false, message: 'Not allowed' }
    const base = viewState()?.url
    const wc = pageWc()
    const typed = String(text ?? '').trim()
    if (!base || !wc || wc.isDestroyed()) return { ok: false, message: 'Start the site first' }
    if (!typed) return { ok: false, message: 'Type a page, like /about' }
    let target: URL
    try {
      target = /^https?:\/\//i.test(typed)
        ? new URL(typed)
        : /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(typed)
          ? new URL(`http://${typed}`)
          : new URL(typed.startsWith('/') ? typed : `/${typed}`, base)
    } catch {
      return { ok: false, message: "That isn't an address" }
    }
    if (target.origin === new URL(base).origin) {
      void wc.loadURL(target.href).catch(() => {})
      return { ok: true, url: target.href }
    }
    if (LOCAL_ADDRESS.test(target.href))
      return { ok: false, message: 'That is another server on your computer, not this project' }
    void shell.openExternal(target.href)
    return { ok: true, url: target.href, external: true }
  })
  // Where the quick tab wants the page (null: not now)
  ipcMain.on('preview:rect', (e, r: unknown) => {
    if (!trusted(e)) return
    const from = BrowserWindow.fromWebContents(e.sender)
    // A window that isn't showing the page can only ask for it, not take it away
    if (!r && from !== host) return
    if (r && from) hostTo(from)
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
    if (!trusted(e) || typeof f !== 'number') return
    zoom = Math.max(0.25, Math.min(1, f))
    if (BrowserWindow.fromWebContents(e.sender) === quickHost) site?.webContents.setZoomFactor(zoom)
  })
  ipcMain.on('preview:phone', (e, on: unknown) => {
    if (!trusted(e)) return
    if (phone === (on === true)) return
    phone = on === true
    void applyPhoneStyle()
  })
  // Point and change: draw on the preview, say what should change
  ipcMain.handle('preview:point', async (e) => {
    if (!trusted(e)) return null
    const wc = pageWc()
    if (!wc || !viewState()?.url) throw new Error('Start the preview first')
    wc.focus()
    const s = await pointAndAsk(wc, wc.getZoomFactor(), siteDir())
    return s ? makeChange(wc, s) : null
  })

  // The same while holding Ctrl+Alt: the bar records what's said, the page draws
  ipcMain.handle('preview:hold-audio', async (e, audio: unknown, mime: unknown) => {
    if (!trusted(e)) return
    const wc = pageWc()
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
    if (!trusted(e)) return []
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
    if (!trusted(e)) return
    void cancelPoint()
  })

  ipcMain.on('preview:action', (e, a: { type?: unknown }) => {
    if (!trusted(e)) return
    const run = current ? runs.get(current) : undefined
    switch (a?.type) {
      case 'reload':
        pageWc()?.reloadIgnoringCache()
        break
      case 'back': {
        const h = pageWc()?.navigationHistory
        if (h?.canGoBack()) h.goBack()
        break
      }
      case 'forward': {
        const h = pageWc()?.navigationHistory
        if (h?.canGoForward()) h.goForward()
        break
      }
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
      case 'install-python':
        if (run) {
          run.set({
            status: 'installing',
            error: null,
            note: 'Installing Python for you (a minute or two)…'
          })
          void installPython((text) => run.set({ note: text })).then((ok) => {
            if (ok) void run.start()
            else
              run.set({
                status: 'error',
                note: null,
                error:
                  "Python didn't install here. The download page is open in your browser: install it, then press Try again."
              })
          })
        }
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
