import { spawn, spawnSync, type ChildProcess } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { get as httpGet } from 'http'
import { createServer as netServer } from 'net'
import { dirname, join } from 'path'
import { findPython } from './python-runtime'
import { envFor, findNode } from './runtime'

// A project's backend, running on this computer next to its website in the
// preview: Django, Flask, FastAPI, or a Node server. Python backends get a
// virtual environment of their own (the project's .venv, made once), so
// nothing is installed into the computer's Python.

export type BackendInfo = {
  rootDir: string
  runtime: 'node' | 'python'
  framework: string
  buildCommand: string
  startCommand: string
}

export type BackendStatus =
  | 'idle'
  | 'needs-python'
  | 'needs-node'
  | 'installing'
  | 'starting'
  | 'running'
  | 'error'
  | 'stopped'

export type BackendView = {
  framework: string
  folder: string // shown as where it runs from
  status: BackendStatus
  url: string | null
  note: string | null
  error: string | null
}

const win = process.platform === 'win32'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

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

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = netServer()
    s.once('error', () => resolve(false))
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)))
  })
}

// The usual port when it's free (code often has localhost:8000 written in it),
// otherwise any free one
export async function pickPort(preferred: number): Promise<number> {
  if (await portFree(preferred)) return preferred
  return new Promise((resolve, reject) => {
    const s = netServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port
      s.close(() => resolve(p))
    })
  })
}

export function preferredPort(info: BackendInfo): number {
  if (info.framework === 'Flask') return 5000
  if (info.runtime === 'python') return 8000
  return 5000
}

function killTree(pid: number, wait = false): void {
  try {
    if (win) {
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

// KEY=value lines from .env files (the backend's own, then the project's)
function loadEnv(dirs: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const dir of [...dirs].reverse()) {
    for (const name of ['.env', '.env.local']) {
      let text: string
      try {
        const buf = readFileSync(join(dir, name))
        text = (buf.includes(0) ? Buffer.from(buf.filter((b) => b !== 0)) : buf).toString('utf8')
      } catch {
        continue
      }
      for (const raw of text.split(/\r?\n/)) {
        const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw)
        if (!m) continue
        let v = m[2].trim()
        const q = /^(['"`])([\s\S]*)\1$/.exec(v)
        v = q ? q[2] : v.replace(/\s+#.*$/, '')
        out[m[1]] = v
      }
    }
  }
  return out
}

// The project's own virtual environment, if it has one
function existingVenv(dirs: string[]): string | null {
  for (const dir of dirs) {
    for (const name of ['.venv', 'venv', 'env', '.env-py']) {
      const v = join(dir, name)
      if (existsSync(join(v, 'pyvenv.cfg'))) return v
    }
  }
  return null
}
const venvPython = (venv: string): string =>
  win ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python')

// "app = Flask(__name__)" in app.py -> { module: 'app', variable: 'app' }
function findAppObject(dir: string, maker: RegExp): { module: string; variable: string } | null {
  const likely = ['app.py', 'main.py', 'wsgi.py', 'server.py', 'run.py', 'api.py', 'application.py']
  let files: string[]
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.py'))
  } catch {
    return null
  }
  files.sort((a, b) => Number(likely.includes(b)) - Number(likely.includes(a)))
  for (const f of [...files, ...['app', 'src'].flatMap((d) => likely.map((l) => `${d}/${l}`))]) {
    let text: string
    try {
      text = readFileSync(join(dir, f), 'utf8')
    } catch {
      continue
    }
    const m = new RegExp(`^(\\w+)\\s*(?::[^=]+)?=\\s*${maker.source}`, 'm').exec(text)
    if (m) return { module: f.replace(/\.py$/, '').replace(/[\\/]/g, '.'), variable: m[1] }
  }
  return null
}

function fileHash(path: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex')
  } catch {
    return null
  }
}

export class BackendRun {
  view: BackendView
  child: ChildProcess | null = null
  stopped = false
  port = 0

  constructor(
    public dir: string, // where the backend lives
    public projectDir: string,
    public info: BackendInfo,
    private changed: () => void,
    private line: (text: string) => void
  ) {
    this.view = {
      framework: info.framework,
      folder: info.rootDir || '.',
      status: 'idle',
      url: null,
      note: null,
      error: null
    }
  }

  private set(p: Partial<BackendView>): void {
    Object.assign(this.view, p)
    this.changed()
  }

  // Run a step to its end (pip install, migrate), showing its output
  private step(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<boolean> {
    return new Promise((done) => {
      const child = spawn(cmd, args, { cwd: this.dir, env, windowsHide: true })
      this.child = child
      const out = (d: Buffer): void => this.line(String(d))
      child.stdout?.on('data', out)
      child.stderr?.on('data', out)
      child.on('error', (e) => {
        this.line(e.message)
        done(false)
      })
      child.on('close', (code) => {
        if (this.child === child) this.child = null
        done(code === 0)
      })
    })
  }

  async start(port: number): Promise<void> {
    this.stopped = false
    this.port = port
    this.set({ status: 'starting', url: null, error: null, note: 'Getting the backend ready…' })
    try {
      if (this.info.runtime === 'python') await this.startPython()
      else await this.startNode()
    } catch (err) {
      if (!this.stopped) this.set({ status: 'error', note: null, error: (err as Error).message })
    }
  }

  private async startPython(): Promise<void> {
    const py = findPython()
    if (!py) {
      return this.set({
        status: 'needs-python',
        note: null,
        error: `This ${this.info.framework} backend needs Python, and it isn't on this computer yet.`
      })
    }
    // Its own space for packages: the project's venv, or a new .venv here
    let venv = existingVenv([this.dir, this.projectDir])
    if (!venv) {
      this.set({
        status: 'installing',
        note: 'Making a Python space for the backend (first time only)…'
      })
      venv = join(this.dir, '.venv')
      this.line(`Creating ${venv} with Python ${py.version}`)
      const ok = await this.step(py.exe, ['-m', 'venv', venv], process.env)
      if (this.stopped) return
      if (!ok)
        throw new Error("Couldn't make a Python environment for the backend. See the output.")
    }
    const python = venvPython(venv)
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...loadEnv([this.dir, this.projectDir]),
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8',
      PORT: String(this.port),
      VIRTUAL_ENV: venv,
      PATH: `${dirname(python)}${win ? ';' : ':'}${process.env.PATH ?? ''}`
    }

    // Packages: again only when requirements.txt changed since the last install
    const reqs = join(this.dir, 'requirements.txt')
    const stamp = join(venv, '.oneroof-requirements')
    const hash = fileHash(reqs)
    let last: string | null = null
    try {
      last = readFileSync(stamp, 'utf8').trim()
    } catch {
      /* never installed by oneroof */
    }
    if (hash && hash !== last) {
      this.set({ status: 'installing', note: 'Installing the backend’s packages…' })
      const ok = await this.step(
        python,
        ['-m', 'pip', 'install', '-r', 'requirements.txt', '--disable-pip-version-check'],
        env
      )
      if (this.stopped) return
      if (!ok) throw new Error('Installing the backend’s packages failed. See the output.')
      writeFileSync(stamp, hash)
    }

    let args: string[]
    if (existsSync(join(this.dir, 'manage.py'))) {
      // Django: bring the database up to date, then its own dev server
      this.set({ status: 'starting', note: 'Setting up the database…' })
      const ok = await this.step(python, ['manage.py', 'migrate', '--noinput'], env)
      if (this.stopped) return
      if (!ok) this.line('Database setup reported a problem; starting the server anyway.')
      args = ['manage.py', 'runserver', `127.0.0.1:${this.port}`]
    } else if (this.info.framework === 'FastAPI') {
      const app = findAppObject(this.dir, /FastAPI\(/)
      if (!app) throw new Error("Couldn't find the FastAPI app (a line like app = FastAPI()).")
      args = [
        '-m',
        'uvicorn',
        `${app.module}:${app.variable}`,
        '--host',
        '127.0.0.1',
        '--port',
        String(this.port),
        '--reload'
      ]
    } else if (this.info.framework === 'Flask') {
      const app = findAppObject(this.dir, /Flask\(/)
      if (!app) throw new Error("Couldn't find the Flask app (a line like app = Flask(__name__)).")
      args = [
        '-m',
        'flask',
        '--app',
        `${app.module}:${app.variable}`,
        'run',
        '--host',
        '127.0.0.1',
        '--port',
        String(this.port),
        '--debug'
      ]
    } else {
      throw new Error(`oneroof doesn't know how to start this ${this.info.framework} backend yet.`)
    }
    this.set({ status: 'starting', note: `Starting ${this.info.framework}…` })
    this.serve(python, args, env)
    await this.waitUntilReady()
  }

  private async startNode(): Promise<void> {
    const node = findNode()
    if (!node) {
      return this.set({ status: 'needs-node', note: null, error: 'This backend needs Node.js.' })
    }
    const env = envFor(node, {
      ...loadEnv([this.dir, this.projectDir]),
      PORT: String(this.port),
      FORCE_COLOR: '0'
    })
    if (!existsSync(join(this.dir, 'node_modules'))) {
      this.set({ status: 'installing', note: 'Installing the backend’s packages…' })
      const ok = await this.step(
        node.node,
        [node.npmCli, 'install', '--no-fund', '--no-audit'],
        env
      )
      if (this.stopped) return
      if (!ok) throw new Error('Installing the backend’s packages failed. See the output.')
    }
    let script = 'start'
    try {
      const pkg = JSON.parse(readFileSync(join(this.dir, 'package.json'), 'utf8'))
      if (pkg.scripts?.dev) script = 'dev'
      else if (!pkg.scripts?.start) {
        const main =
          pkg.main ?? (existsSync(join(this.dir, 'server.js')) ? 'server.js' : 'index.js')
        this.set({ status: 'starting', note: `Starting ${this.info.framework}…` })
        this.serve(node.node, [main], env)
        return this.waitUntilReady()
      }
    } catch {
      /* no package.json: npm start fails with a clear message */
    }
    this.set({ status: 'starting', note: `Starting ${this.info.framework}…` })
    this.serve(node.node, [node.npmCli, 'run', script], env)
    await this.waitUntilReady()
  }

  // The long-running server
  private found: string | null = null
  private serve(cmd: string, args: string[], env: NodeJS.ProcessEnv): void {
    this.found = null
    const child = spawn(cmd, args, {
      cwd: this.dir,
      env,
      windowsHide: true,
      detached: !win
    })
    this.child = child
    const out = (d: Buffer): void => {
      const text = String(d)
      this.line(text)
      // A server that picked its own port says where it is
      const m = /https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0):(\d{2,5})/.exec(text)
      if (m && !this.found) this.found = `http://127.0.0.1:${m[1]}`
    }
    child.stdout?.on('data', out)
    child.stderr?.on('data', out)
    child.on('error', (e) => this.set({ status: 'error', note: null, error: e.message }))
    child.on('close', (code) => {
      if (this.child !== child) return
      this.child = null
      if (this.stopped) return
      this.set(
        this.view.status === 'running'
          ? { status: 'stopped', note: null, error: `The backend stopped (exit code ${code}).` }
          : {
              status: 'error',
              note: null,
              error: 'The backend stopped before it was ready. See the output.'
            }
      )
    })
  }

  private async waitUntilReady(): Promise<void> {
    const mine = `http://127.0.0.1:${this.port}`
    const until = Date.now() + 120_000
    const child = this.child
    while (Date.now() < until && !this.stopped && this.child === child && this.child) {
      if (await answers(mine)) return this.set({ status: 'running', url: mine, note: null })
      if (this.found && (await answers(this.found)))
        return this.set({ status: 'running', url: this.found, note: null })
      await sleep(500)
    }
    if (!this.stopped && this.child === child && this.child) {
      this.set({
        status: 'error',
        note: null,
        error: "The backend is running but doesn't answer. See the output."
      })
    }
  }

  stop(wait = false): void {
    this.stopped = true
    if (this.child?.pid) killTree(this.child.pid, wait)
    this.child = null
    if (this.view.status !== 'idle') this.set({ status: 'stopped', note: null })
  }

  // pip install a missing package into the backend's venv, and keep it in requirements.txt
  async addPythonPackage(name: string): Promise<boolean> {
    const venv = existingVenv([this.dir, this.projectDir])
    if (!venv) return false
    const ok = await this.step(
      venvPython(venv),
      ['-m', 'pip', 'install', name, '--disable-pip-version-check'],
      process.env
    )
    if (!ok) return false
    const reqs = join(this.dir, 'requirements.txt')
    try {
      // A UTF-16 file (saved from PowerShell) becomes plain UTF-8 before a line is added
      const raw = existsSync(reqs) ? readFileSync(reqs) : Buffer.alloc(0)
      const text = (raw.includes(0) ? Buffer.from(raw.filter((b) => b !== 0)) : raw)
        .toString('utf8')
        .replace(/^[\uFEFF\uFFFD]+/u, '')
      const listed = text.split(/\r?\n/).some(
        (l) =>
          l
            .trim()
            .toLowerCase()
            .split(/[<>=~![ ;]/)[0] === name.toLowerCase()
      )
      if (!listed) {
        const eol = text.includes('\r\n') ? '\r\n' : '\n'
        writeFileSync(reqs, text + (text && !text.endsWith('\n') ? eol : '') + name + eol)
        writeFileSync(join(venv, '.oneroof-requirements'), fileHash(reqs) ?? '')
      }
    } catch {
      /* installed anyway; requirements.txt stays as it was */
    }
    return true
  }
}
