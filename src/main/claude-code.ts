import { execFile } from 'child_process'
import { existsSync, readdirSync, statSync } from 'fs'
import { homedir } from 'os'
import { delimiter, join } from 'path'

// "Add to Claude Code": find the user's Claude Code and register oneroof's MCP
// bridge with it, so nobody has to paste a command into a terminal. Claude Code
// is often not on the PATH (the VS Code extension brings its own copy), so we
// look in the usual places too.

type Runner = { command: string; prefix: string[]; env: NodeJS.ProcessEnv; where: string }

const win = process.platform === 'win32'
const exe = win ? 'claude.exe' : 'claude'

function newest(paths: string[]): string | null {
  let best: { p: string; t: number } | null = null
  for (const p of paths) {
    try {
      const t = statSync(p).mtimeMs
      if (!best || t > best.t) best = { p, t }
    } catch {
      /* not there */
    }
  }
  return best?.p ?? null
}

// The copy that comes with the Claude Code extension in VS Code, Cursor, etc.
function fromEditorExtension(): string | null {
  const roots = ['.vscode', '.vscode-insiders', '.cursor', '.windsurf'].map((d) =>
    join(homedir(), d, 'extensions')
  )
  const found: string[] = []
  for (const root of roots) {
    let names: string[]
    try {
      names = readdirSync(root)
    } catch {
      continue
    }
    for (const n of names) {
      if (!/^anthropic\.claude-code-/i.test(n)) continue
      const p = join(root, n, 'resources', 'native-binary', exe)
      if (existsSync(p)) found.push(p)
    }
  }
  return newest(found)
}

export function findClaude(): Runner | null {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE

  // 1. On the PATH (a real binary, not a .cmd wrapper, so no shell is needed)
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    const p = join(dir, exe)
    if (existsSync(p)) return { command: p, prefix: [], env, where: 'your PATH' }
  }
  // 2. The native installer's usual homes
  const native = [
    join(homedir(), '.local', 'bin', exe),
    join(homedir(), '.claude', 'local', exe),
    ...(win ? [] : ['/opt/homebrew/bin/claude', '/usr/local/bin/claude'])
  ].find((p) => existsSync(p))
  if (native) return { command: native, prefix: [], env, where: native }

  // 3. An npm global install: run its script with Electron's built-in Node
  const npmRoot = win
    ? join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules')
    : '/usr/local/lib/node_modules'
  const cli = join(npmRoot, '@anthropic-ai', 'claude-code', 'cli.js')
  if (existsSync(cli))
    return {
      command: process.execPath,
      prefix: [cli],
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      where: 'npm'
    }

  // 4. The VS Code (or Cursor) extension's own copy
  const ext = fromEditorExtension()
  if (ext) return { command: ext, prefix: [], env, where: 'the editor extension' }
  return null
}

function run(r: Runner, args: string[], timeout = 40_000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(
      r.command,
      [...r.prefix, ...args],
      { env: r.env, timeout, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}\n${stderr}` })
    )
  })
}

export type ClaudeCodeStatus = {
  found: boolean
  added: boolean
  connected: boolean
  pointsHere: boolean // registered with this copy of oneroof (not the dev copy or an old install)
}

export async function claudeCodeStatus(userData: string): Promise<ClaudeCodeStatus> {
  const r = findClaude()
  if (!r) return { found: false, added: false, connected: false, pointsHere: false }
  const got = await run(r, ['mcp', 'get', 'oneroof'])
  if (!got.ok || !/oneroof/i.test(got.out))
    return { found: true, added: false, connected: false, pointsHere: false }
  return {
    found: true,
    added: true,
    connected: /connected/i.test(got.out) && !/failed|not connected/i.test(got.out),
    pointsHere: got.out.toLowerCase().includes(userData.toLowerCase())
  }
}

// Replace any old oneroof entry, add this one, then check it connects
export async function addToClaudeCode(
  command: string,
  args: string[],
  userData: string
): Promise<ClaudeCodeStatus & { error?: string }> {
  const r = findClaude()
  if (!r) return { found: false, added: false, connected: false, pointsHere: false }
  await run(r, ['mcp', 'remove', '--scope', 'user', 'oneroof'])
  const added = await run(r, [
    'mcp',
    'add',
    '--scope',
    'user',
    'oneroof',
    '-e',
    'ELECTRON_RUN_AS_NODE=1',
    '--',
    command,
    ...args
  ])
  if (!added.ok) {
    const line = added.out.split('\n').find((l) => l.trim()) ?? 'Claude Code said no.'
    return { found: true, added: false, connected: false, pointsHere: false, error: line.trim() }
  }
  return claudeCodeStatus(userData)
}
