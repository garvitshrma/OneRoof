import { BrowserWindow, app, ipcMain } from 'electron'
import { execFileSync } from 'child_process'
import { existsSync } from 'fs'
import { delimiter, dirname, join, resolve } from 'path'
import * as pty from 'node-pty'
import { isPickedFolder } from './folders'
import { envFor, findNode } from './runtime'

// The terminal: the person's own shell, in their project folder, inside
// oneroof. Each project can have several terminals (tabs); they keep running
// when the drawer is closed or another project is showing, and all of them
// stop when oneroof quits. What runs here is only what the person types:
// oneroof and Claude never type into it.

export type ShellId = 'pwsh' | 'powershell' | 'cmd' | 'gitbash' | 'bash' | 'zsh'
type Shell = { id: ShellId; label: string; command: string; args: string[] }

type Session = {
  id: string
  folder: string
  shell: ShellId
  label: string
  proc: pty.IPty | null
  buffer: string // recent output, so a reopened drawer shows where things were
  exitCode: number | null
  startedAt: number
}

export type TerminalTab = {
  id: string
  shell: ShellId
  label: string
  running: boolean
  exitCode: number | null
}

const MAX_BUFFER = 200 * 1024
const MAX_TERMINALS = 10
const sessions = new Map<string, Session>()
let counter = 0

const win = process.platform === 'win32'
const same = (a: string, b: string): boolean =>
  win ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b)

function send(channel: string, data?: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, data)
  }
}

// ───── Which shells this computer has ─────

function onPath(name: string): string | null {
  const dirs = (process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter(Boolean)
  for (const d of dirs) {
    const p = join(d, name)
    if (existsSync(p)) return p
  }
  return null
}

let found: Shell[] | null = null
export function listShells(): Shell[] {
  if (found) return found
  const list: Shell[] = []
  if (win) {
    const sys = process.env.SystemRoot ?? 'C:\\Windows'
    const pwsh =
      onPath('pwsh.exe') ??
      [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')].find(
        existsSync
      )
    if (pwsh) list.push({ id: 'pwsh', label: 'PowerShell 7', command: pwsh, args: ['-NoLogo'] })
    const ps = join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    list.push({
      id: 'powershell',
      label: 'PowerShell',
      command: existsSync(ps) ? ps : 'powershell.exe',
      args: ['-NoLogo']
    })
    const cmd = join(sys, 'System32', 'cmd.exe')
    list.push({
      id: 'cmd',
      label: 'Command Prompt',
      command: existsSync(cmd) ? cmd : 'cmd.exe',
      args: []
    })
    // Git Bash: next to git, or in the usual install folders
    const git = onPath('git.exe')
    const bash = [
      git ? join(dirname(dirname(git)), 'bin', 'bash.exe') : '',
      join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
      join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Git', 'bin', 'bash.exe')
    ].find((p) => p && existsSync(p))
    if (bash)
      list.push({ id: 'gitbash', label: 'Git Bash', command: bash, args: ['--login', '-i'] })
  } else {
    const zsh = ['/bin/zsh', '/usr/bin/zsh'].find(existsSync)
    const bash = ['/bin/bash', '/usr/bin/bash'].find(existsSync)
    const mine = process.env.SHELL ?? ''
    if (zsh) list.push({ id: 'zsh', label: 'zsh', command: zsh, args: ['-l'] })
    if (bash) list.push({ id: 'bash', label: 'bash', command: bash, args: ['-l'] })
    if (mine.endsWith('bash')) list.reverse()
  }
  found = list
  return list
}

// PowerShell first (the one most people have), PowerShell 7 if it's there
function defaultShell(): Shell {
  const l = listShells()
  return l.find((s) => s.id === 'pwsh') ?? l.find((s) => s.id === 'powershell') ?? l[0]
}

// ───── Sessions ─────

function tabOf(s: Session): TerminalTab {
  return { id: s.id, shell: s.shell, label: s.label, running: !!s.proc, exitCode: s.exitCode }
}

export function listTerminals(folder: string): TerminalTab[] {
  return [...sessions.values()]
    .filter((s) => same(s.folder, folder))
    .sort((a, b) => a.startedAt - b.startedAt)
    .map(tabOf)
}

function environment(): Record<string, string> {
  // oneroof's own Node goes first when it has one, so npm works even on a
  // computer without Node installed
  const node = findNode()
  const base = node ? envFor(node) : { ...process.env }
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) if (typeof v === 'string') env[k] = v
  delete env.ELECTRON_RUN_AS_NODE
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'oneroof'
  return env
}

function spawn(s: Session, cols: number, rows: number): void {
  const shell = listShells().find((x) => x.id === s.shell) ?? defaultShell()
  const proc = pty.spawn(shell.command, shell.args, {
    name: 'xterm-256color',
    cols: Math.max(20, Math.floor(cols) || 80),
    rows: Math.max(4, Math.floor(rows) || 20),
    cwd: s.folder,
    env: environment()
  })
  s.proc = proc
  s.exitCode = null
  proc.onData((data) => {
    if (s.proc !== proc) return
    s.buffer = (s.buffer + data).slice(-MAX_BUFFER)
    send('terminal:data', { id: s.id, data })
  })
  proc.onExit(({ exitCode }) => {
    if (s.proc !== proc) return
    s.proc = null
    s.exitCode = exitCode
    send('terminal:exit', { id: s.id, code: exitCode })
  })
}

export function openTerminal(
  folder: string,
  shellId: ShellId | undefined,
  cols: number,
  rows: number
): TerminalTab {
  const dir = resolve(folder)
  if (!isPickedFolder(dir))
    throw new Error('The terminal opens only in a project folder you picked in oneroof')
  if (!existsSync(dir)) throw new Error("This project's folder isn't there any more")
  if (sessions.size >= MAX_TERMINALS)
    throw new Error(`${MAX_TERMINALS} terminals are open already. Close one to open another.`)
  const shell = listShells().find((x) => x.id === shellId) ?? defaultShell()
  const mine = listTerminals(dir).filter((t) => t.shell === shell.id).length
  const s: Session = {
    id: `t${++counter}`,
    folder: dir,
    shell: shell.id,
    label: mine ? `${shell.label} ${mine + 1}` : shell.label,
    proc: null,
    buffer: '',
    exitCode: null,
    startedAt: Date.now()
  }
  sessions.set(s.id, s)
  spawn(s, cols, rows)
  return tabOf(s)
}

// A terminal that ended (the person typed exit) starts again in place
export function restartTerminal(id: string, cols: number, rows: number): TerminalTab | null {
  const s = sessions.get(id)
  if (!s) return null
  if (!s.proc) {
    s.buffer = ''
    spawn(s, cols, rows)
  }
  return tabOf(s)
}

// Stop the shell and everything started from it (a dev server keeps running otherwise)
function kill(s: Session): void {
  const proc = s.proc
  s.proc = null
  if (!proc) return
  if (win) {
    try {
      execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000
      })
    } catch {
      /* already gone */
    }
  }
  try {
    proc.kill()
  } catch {
    /* already gone */
  }
}

export function closeTerminal(id: string): void {
  const s = sessions.get(id)
  if (!s) return
  sessions.delete(id)
  kill(s)
  send('terminal:closed', { id })
}

function stopAll(): void {
  for (const s of sessions.values()) kill(s)
  sessions.clear()
}

// ───── IPC ─────

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown, d: number): number => (Number.isFinite(Number(v)) ? Number(v) : d)

export function registerTerminalIpc(): void {
  ipcMain.handle('terminal:shells', () =>
    listShells().map(({ id, label }) => ({ id, label, default: id === defaultShell().id }))
  )
  ipcMain.handle('terminal:list', (_e, folder: unknown) =>
    str(folder) ? listTerminals(str(folder)) : []
  )
  ipcMain.handle(
    'terminal:open',
    (_e, folder: unknown, shell: unknown, cols: unknown, rows: unknown) =>
      openTerminal(
        str(folder),
        (str(shell) || undefined) as ShellId | undefined,
        num(cols, 80),
        num(rows, 20)
      )
  )
  ipcMain.handle('terminal:restart', (_e, id: unknown, cols: unknown, rows: unknown) =>
    restartTerminal(str(id), num(cols, 80), num(rows, 20))
  )
  ipcMain.handle('terminal:close', (_e, id: unknown) => closeTerminal(str(id)))
  ipcMain.handle('terminal:buffer', (_e, id: unknown) => sessions.get(str(id))?.buffer ?? '')
  ipcMain.on('terminal:write', (_e, id: unknown, data: unknown) => {
    const s = sessions.get(str(id))
    if (s?.proc && typeof data === 'string' && data.length <= 100_000) s.proc.write(data)
  })
  ipcMain.on('terminal:resize', (_e, id: unknown, cols: unknown, rows: unknown) => {
    const s = sessions.get(str(id))
    const c = Math.floor(Number(cols))
    const r = Math.floor(Number(rows))
    if (s?.proc && c >= 20 && r >= 4 && c < 1000 && r < 500) {
      try {
        s.proc.resize(c, r)
      } catch {
        /* the shell just ended */
      }
    }
  })
  app.on('will-quit', stopAll)
}
