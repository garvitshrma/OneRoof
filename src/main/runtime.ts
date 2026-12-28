import { app } from 'electron'
import { spawn } from 'child_process'
import { createHash } from 'crypto'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync
} from 'fs'
import { delimiter, dirname, join } from 'path'

// Node.js for running projects (npm install, npm run dev). oneroof uses the
// Node already on the computer if there is one. If not, it can install its own
// private copy: the official build from nodejs.org, checked against the
// checksums nodejs.org publishes, unpacked into oneroof's folder. No admin
// prompt, nothing added to the system or the PATH.
//
// The same shape (find it, or install a private copy) is meant for Python and
// other runtimes later.

export type NodeRuntime = {
  node: string // the node program
  npmCli: string // npm's own script, run with node (no .cmd shell needed)
  binDir: string // goes first on PATH for the project's scripts
  source: 'system' | 'oneroof'
  version?: string
}

const win = process.platform === 'win32'
const exe = win ? 'node.exe' : 'node'
const privateRoot = (): string => join(app.getPath('userData'), 'runtimes', 'node')

// npm ships next to node; where exactly depends on the platform and installer
// (node is often a link, as with Homebrew: look next to the real file too)
function npmCliFor(node: string): string | null {
  let real = node
  try {
    real = realpathSync(node)
  } catch {
    /* keep the link */
  }
  const candidates = [...new Set([dirname(node), dirname(real)])].flatMap((dir) => [
    join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), // Windows layout
    join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), // macOS / Linux
    join(dir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  ])
  return candidates.find((c) => existsSync(c)) ?? null
}

function fromDir(dir: string, source: NodeRuntime['source']): NodeRuntime | null {
  const node = join(dir, exe)
  if (!existsSync(node)) return null
  const npmCli = npmCliFor(node)
  return npmCli ? { node, npmCli, binDir: dir, source } : null
}

// oneroof's own copy: runtimes/node/<version folder>/
function privateNode(): NodeRuntime | null {
  const root = privateRoot()
  if (!existsSync(root)) return null
  const dirs = readdirSync(root)
    .filter((n) => n.startsWith('node-v'))
    .sort()
    .reverse()
  for (const d of dirs) {
    const r = fromDir(win ? join(root, d) : join(root, d, 'bin'), 'oneroof')
    if (r) return { ...r, version: /node-v([\d.]+)/.exec(d)?.[1] }
  }
  return null
}

function systemNode(): NodeRuntime | null {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  if (win) {
    const pf = process.env.ProgramFiles ?? 'C:\\Program Files'
    dirs.push(join(pf, 'nodejs'))
  } else {
    dirs.push('/usr/local/bin', '/opt/homebrew/bin', '/usr/bin')
  }
  for (const dir of dirs) {
    const r = fromDir(dir, 'system')
    if (r) return r
  }
  return null
}

let cached: NodeRuntime | null | undefined
export function findNode(): NodeRuntime | null {
  if (cached) return cached
  // For testing the "no Node.js on this computer" path without uninstalling it:
  // start oneroof with ONEROOF_IGNORE_SYSTEM_NODE=1 and it acts as if there's none
  const ignoreSystem = process.env.ONEROOF_IGNORE_SYSTEM_NODE === '1'
  cached = (ignoreSystem ? null : systemNode()) ?? privateNode()
  return cached
}

// --- Installing a private copy ---

type Progress = (text: string) => void

function platformName(): { os: string; ext: 'zip' | 'tar.gz' } {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  if (win) return { os: `win-${arch}`, ext: 'zip' }
  if (process.platform === 'darwin') return { os: `darwin-${arch}`, ext: 'tar.gz' }
  return { os: `linux-${arch}`, ext: 'tar.gz' }
}

// The newest LTS release, from nodejs.org's own list
async function latestLts(): Promise<string> {
  const res = await fetch('https://nodejs.org/dist/index.json')
  if (!res.ok) throw new Error(`nodejs.org answered ${res.status}`)
  const list = (await res.json()) as Array<{ version: string; lts: string | false }>
  const lts = list.find((r) => r.lts)
  if (!lts) throw new Error('nodejs.org listed no LTS version')
  return lts.version // like "v22.12.0"
}

async function download(url: string, file: string, onProgress: Progress): Promise<string> {
  const res = await fetch(url)
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`)
  const total = Number(res.headers.get('content-length')) || 0
  const hash = createHash('sha256')
  const out = createWriteStream(file)
  let got = 0
  let lastShown = 0
  const reader = res.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    hash.update(value)
    got += value.length
    if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
    if (total && Date.now() - lastShown > 300) {
      lastShown = Date.now()
      onProgress(`Downloading Node.js… ${Math.round((got / total) * 100)}%`)
    }
  }
  await new Promise<void>((resolve, reject) =>
    out.end((err?: Error | null) => (err ? reject(err) : resolve()))
  )
  return hash.digest('hex')
}

// Unpack with the tar that comes with Windows 10+, macOS and Linux
function unpack(archive: string, into: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xf', archive, '-C', into], { windowsHide: true })
    let err = ''
    child.stderr.on('data', (d) => (err += d))
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(err.trim() || `tar exited with ${code}`))
    )
  })
}

let installing: Promise<NodeRuntime> | null = null

export function installNode(onProgress: Progress): Promise<NodeRuntime> {
  installing ??= (async () => {
    try {
      onProgress('Finding the latest Node.js…')
      const version = await latestLts()
      const { os, ext } = platformName()
      const name = `node-${version}-${os}`
      const base = `https://nodejs.org/dist/${version}`
      const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text()
      const expected = sums
        .split('\n')
        .map((l) => l.trim().split(/\s+/))
        .find(([, f]) => f === `${name}.${ext}`)?.[0]
      if (!expected) throw new Error(`nodejs.org has no checksum for ${name}.${ext}`)

      const root = privateRoot()
      mkdirSync(root, { recursive: true })
      const archive = join(root, `${name}.${ext}.part`)
      const actual = await download(`${base}/${name}.${ext}`, archive, onProgress)
      if (actual !== expected) {
        rmSync(archive, { force: true })
        throw new Error(
          "The download didn't match nodejs.org's checksum, so oneroof threw it away. Try again."
        )
      }
      onProgress('Unpacking Node.js…')
      const tmp = join(root, `.unpack-${Date.now()}`)
      mkdirSync(tmp, { recursive: true })
      await unpack(archive, tmp)
      rmSync(archive, { force: true })
      const unpacked = readdirSync(tmp).find((n) => n.startsWith('node-v'))
      if (!unpacked) throw new Error('The Node.js download was empty')
      rmSync(join(root, unpacked), { recursive: true, force: true })
      renameSync(join(tmp, unpacked), join(root, unpacked))
      rmSync(tmp, { recursive: true, force: true })

      cached = undefined
      const r = privateNode()
      if (!r) throw new Error('Node.js was installed but oneroof could not find it')
      onProgress(`Node.js ${version} is ready`)
      return r
    } finally {
      installing = null
    }
  })()
  return installing
}

// The environment for a project's commands: this Node first on the PATH
export function envFor(r: NodeRuntime, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra }
  delete env.ELECTRON_RUN_AS_NODE
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
  env[key] = [r.binDir, env[key] ?? ''].filter(Boolean).join(delimiter)
  return env
}
