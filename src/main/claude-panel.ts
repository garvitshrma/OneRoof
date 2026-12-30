import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { spawn } from 'child_process'
import { readFileSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'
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
  'Use get_preview to read errors from the running site.'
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
  const s: Session = { proc, folder: dir, buffer: '', usedAt: Date.now() }
  const startedAt = Date.now()
  sessions.set(k, s)
  markUsed(dir)
  proc.onData((data) => {
    if (sessions.get(k) !== s) return
    s.buffer = (s.buffer + data).slice(-MAX_BUFFER)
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

// Type a request into a project's Claude and press Enter
function writePrompt(folder: string, text: string): void {
  const s = sessions.get(key(folder))
  if (!s) return
  s.usedAt = Date.now()
  const oneLine = text.replace(/\r?\n+/g, ' ').trim()
  s.proc.write(oneLine)
  setTimeout(() => s.proc.write('\r'), 120) // after the text lands, like a person would
}

// Point and change, sent to Claude: start it if needed, then ask
export function askClaude(folder: string, request: string): void {
  sendToClaude(
    folder,
    `I circled something in oneroof's live preview and said: "${request}". Use get_selection to see what I circled, make the change, then check it with look_at_preview.`
  )
}

// Any request for a project's Claude: show the panel, start Claude if needed, ask
export function sendToClaude(folder: string, prompt: string): void {
  if (!findClaude())
    throw new Error("Claude Code isn't installed yet. Open the Claude panel to install it")
  send('claude:open', { folder: resolve(folder) }) // the main window shows the panel
  startClaude(folder, 100, 30, prompt)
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

export function registerClaudePanelIpc(): void {
  ipcMain.handle('claude:status', (_e, folder: unknown) => panelStatus(str(folder) || undefined))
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
  ipcMain.handle('claude:install', () => installClaude())
  ipcMain.handle('claude:install-page', () =>
    shell.openExternal('https://docs.claude.com/en/docs/claude-code/setup')
  )
  app.on('will-quit', stopAll)
}
