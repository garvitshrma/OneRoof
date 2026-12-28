import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { writeJsonAtomic } from './storage'

// "Add to Claude" and "Add to Cursor": write oneroof's entry into the editor's
// MCP config file, keeping every other server already listed there. The old
// file is kept next to it as .before-oneroof the first time we change it.

export type DesktopEditor = 'claudeDesktop' | 'cursor'
export type EditorStatus = {
  found: boolean
  added: boolean
  connected: boolean
  pointsHere: boolean
  restart?: boolean // the editor needs a restart to load it
  error?: string
}
type Server = { command: string; args: string[]; env: Record<string, string> }

const win = process.platform === 'win32'
const roaming = (): string => process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming')
const local = (): string => process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')

// Claude Desktop keeps its config in its own app-data folder. The Microsoft
// Store version keeps it inside its package folder instead.
function claudeFiles(): { files: string[]; installed: boolean } {
  const name = 'claude_desktop_config.json'
  if (process.platform === 'darwin') {
    const dir = join(homedir(), 'Library', 'Application Support', 'Claude')
    return {
      files: [join(dir, name)],
      installed: existsSync(dir) || existsSync('/Applications/Claude.app')
    }
  }
  if (!win) {
    const dir = join(homedir(), '.config', 'Claude')
    return { files: [join(dir, name)], installed: existsSync(dir) }
  }
  const files: string[] = []
  const regular = join(roaming(), 'Claude')
  if (existsSync(regular)) files.push(join(regular, name))
  try {
    for (const pkg of readdirSync(join(local(), 'Packages'))) {
      if (!/^(Anthropic\.)?Claude/i.test(pkg)) continue
      const dir = join(local(), 'Packages', pkg, 'LocalCache', 'Roaming', 'Claude')
      if (existsSync(dir)) files.push(join(dir, name))
    }
  } catch {
    /* no Store apps */
  }
  const installed = files.length > 0 || existsSync(join(local(), 'AnthropicClaude'))
  if (!files.length) files.push(join(regular, name))
  return { files, installed }
}

function cursorFiles(): { files: string[]; installed: boolean } {
  const dir = join(homedir(), '.cursor')
  return { files: [join(dir, 'mcp.json')], installed: existsSync(dir) }
}

const locate = (e: DesktopEditor): { files: string[]; installed: boolean } =>
  e === 'claudeDesktop' ? claudeFiles() : cursorFiles()

type Read = { ok: true; json: Record<string, unknown> } | { ok: false; error: string }
function read(file: string): Read {
  if (!existsSync(file)) return { ok: true, json: {} }
  const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  if (!text.trim()) return { ok: true, json: {} }
  try {
    const json = JSON.parse(text)
    if (!json || typeof json !== 'object' || Array.isArray(json))
      return { ok: false, error: `${file} isn't a settings object, so oneroof left it alone.` }
    return { ok: true, json }
  } catch {
    return {
      ok: false,
      error: `${file} has a typo in it (it isn't valid JSON), so oneroof left it alone. Fix it or paste the setup by hand.`
    }
  }
}

function entryOf(json: Record<string, unknown>): Partial<Server> | null {
  const servers = json.mcpServers as Record<string, unknown> | undefined
  const e = servers && typeof servers === 'object' ? servers.oneroof : undefined
  return e && typeof e === 'object' ? (e as Partial<Server>) : null
}

export function editorStatus(editor: DesktopEditor, userData: string): EditorStatus {
  const { files, installed } = locate(editor)
  let added = false
  let pointsHere = false
  for (const f of files) {
    const r = read(f)
    if (!r.ok) continue
    const e = entryOf(r.json)
    if (!e) continue
    added = true
    if (
      Array.isArray(e.args) &&
      e.args.some((a) => String(a).toLowerCase() === userData.toLowerCase())
    )
      pointsHere = true
  }
  return { found: installed || added, added, connected: false, pointsHere }
}

export function addToEditor(editor: DesktopEditor, server: Server, userData: string): EditorStatus {
  const { files, installed } = locate(editor)
  if (!installed) return { found: false, added: false, connected: false, pointsHere: false }
  for (const f of files) {
    const r = read(f)
    if (!r.ok) return { ...editorStatus(editor, userData), error: r.error }
    const json = r.json
    const before = entryOf(json)
    const servers =
      json.mcpServers && typeof json.mcpServers === 'object' && !Array.isArray(json.mcpServers)
        ? (json.mcpServers as Record<string, unknown>)
        : {}
    json.mcpServers = { ...servers, oneroof: server }
    try {
      mkdirSync(dirname(f), { recursive: true })
      const backup = `${f}.before-oneroof`
      if (existsSync(f) && !before && !existsSync(backup)) copyFileSync(f, backup)
      writeJsonAtomic(f, json)
    } catch (err) {
      return {
        ...editorStatus(editor, userData),
        error: `Couldn't write ${f}: ${(err as Error).message}`
      }
    }
  }
  return { ...editorStatus(editor, userData), restart: true }
}
