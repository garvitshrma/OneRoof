import { spawn, spawnSync } from 'child_process'
import { existsSync, readdirSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { shell } from 'electron'

// Python for running backends (Django, Flask, FastAPI). oneroof uses the one on
// this computer; it never changes it. Each project gets its own virtual
// environment (backend-run.ts), so packages never mix between projects.

export type PythonRuntime = { exe: string; version: string }

const win = process.platform === 'win32'
let cached: { at: number; py: PythonRuntime | null } | null = null

// Ask a candidate Python where it really lives and which version it is.
// The Microsoft Store placeholder (WindowsApps\python.exe) only opens the
// Store: it fails this check, so it's skipped.
function probe(cmd: string, args: string[]): PythonRuntime | null {
  try {
    const r = spawnSync(
      cmd,
      [...args, '-c', 'import sys;print(sys.executable);print("%d.%d.%d" % sys.version_info[:3])'],
      { timeout: 8000, windowsHide: true, encoding: 'utf8' }
    )
    if (r.status !== 0 || !r.stdout) return null
    const [exe, version] = r.stdout.trim().split(/\r?\n/)
    const [major, minor] = (version ?? '').split('.').map(Number)
    if (major !== 3 || minor < 8 || !exe || /WindowsApps/i.test(exe)) return null
    return { exe: exe.trim(), version: version.trim() }
  } catch {
    return null
  }
}

// The newest python.exe in the usual Windows install folders
function installedOnWindows(): string[] {
  const roots = [
    join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs', 'Python'),
    join(process.env.ProgramFiles ?? 'C:\\Program Files'),
    'C:\\'
  ]
  const found: string[] = []
  for (const root of roots) {
    try {
      for (const name of readdirSync(root)) {
        if (!/^Python3\d+$/i.test(name)) continue
        const exe = join(root, name, 'python.exe')
        if (existsSync(exe)) found.push(exe)
      }
    } catch {
      /* not there */
    }
  }
  // Python313 before Python39
  return found.sort(
    (a, b) => Number(/(\d+)\\python/i.exec(b)?.[1]) - Number(/(\d+)\\python/i.exec(a)?.[1])
  )
}

export function findPython(): PythonRuntime | null {
  if (cached && Date.now() - cached.at < 60_000) return cached.py
  const tries: Array<[string, string[]]> = win
    ? [
        ['py', ['-3']],
        ['python', []],
        ['python3', []],
        ...installedOnWindows().map((p): [string, string[]] => [p, []])
      ]
    : [
        ['python3', []],
        ['python', []]
      ]
  let py: PythonRuntime | null = null
  for (const [cmd, args] of tries) {
    py = probe(cmd, args)
    if (py) break
  }
  cached = { at: Date.now(), py }
  return py
}

export function forgetPython(): void {
  cached = null
}

// Install Python for this user only (no administrator rights) with winget,
// Windows' own installer. Without winget: python.org's download page.
export function installPython(onLine: (line: string) => void): Promise<boolean> {
  if (!win) {
    void shell.openExternal('https://www.python.org/downloads/')
    return Promise.resolve(false)
  }
  return new Promise((done) => {
    const child = spawn(
      'winget',
      [
        'install',
        '--exact',
        '--id',
        'Python.Python.3.12',
        '--scope',
        'user',
        '--silent',
        '--accept-package-agreements',
        '--accept-source-agreements'
      ],
      { windowsHide: true }
    )
    const out = (d: Buffer): void => {
      for (const l of String(d).split(/\r?\n/)) {
        const line = l.replace(/[^\x20-\x7e]/g, '').trim() // winget draws progress bars
        if (line.length > 3) onLine(line.slice(0, 160))
      }
    }
    child.stdout?.on('data', out)
    child.stderr?.on('data', out)
    child.on('error', () => {
      void shell.openExternal('https://www.python.org/downloads/')
      done(false)
    })
    child.on('close', () => {
      forgetPython()
      done(!!findPython())
    })
  })
}
