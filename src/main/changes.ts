import { ipcMain, shell } from 'electron'
import { spawn } from 'child_process'
import fs from 'fs'
import { delimiter, join, relative, resolve, sep } from 'path'
import git from 'isomorphic-git'
import { gitFs } from './git-fs'
import { listChanges } from './commit-message'
import { isPickedFolder } from './folders'
import { sendToClaude } from './claude-panel'

// The Changes panel: what changed in a project since it was last saved to
// GitHub, file by file. Reading is free; changing a file (Edit, Undo) only
// happens when the person presses the button.
//
// Key files (.env and friends) are listed but their contents never leave this
// process, like everywhere else in oneroof.

export type ChangedFile = {
  path: string
  kind: 'added' | 'changed' | 'removed'
  added: number // lines added
  removed: number // lines removed
  binary?: boolean
  secret?: boolean
}

export type FileVersions = {
  path: string
  kind: ChangedFile['kind']
  before: string | null // at the last save (null: the file is new)
  after: string | null // on disk now (null: the file was deleted)
  binary?: boolean
  secret?: boolean
  tooBig?: boolean
}

const MAX_BYTES = 1_500_000 // bigger files are listed but not shown
const SECRET_FILE = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore)|id_rsa.*|credentials.*)$/i
const isSecret = (path: string): boolean =>
  SECRET_FILE.test(path) && !/\.(example|sample|template)$/i.test(path)

const isBinary = (buf: Uint8Array): boolean => {
  const n = Math.min(buf.length, 8000)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

// The project folder, checked: one the person picked, with git in it
function project(folder: unknown): string {
  const dir = resolve(String(folder ?? ''))
  if (!isPickedFolder(dir)) throw new Error('Please choose this folder again in the Code block')
  return dir
}

// A file inside the project, never outside it and never inside .git
function fileIn(dir: string, path: unknown): string {
  if (typeof path !== 'string' || !path) throw new Error('No file given')
  const full = resolve(dir, path)
  const rel = relative(dir, full)
  if (!rel || rel.startsWith('..') || resolve(rel) === rel)
    throw new Error('That file is outside the project')
  if (rel.split(sep)[0] === '.git') throw new Error("oneroof doesn't change git's own files")
  return full
}

const hasGit = (dir: string): boolean => fs.existsSync(join(dir, '.git'))

// The file as it was at the last save, or null when it's new
async function headVersion(dir: string, path: string): Promise<Uint8Array | null> {
  try {
    const oid = await git.resolveRef({ fs: gitFs(dir), dir, ref: 'HEAD' })
    const { blob } = await git.readBlob({ fs: gitFs(dir), dir, oid, filepath: path })
    return blob
  } catch {
    return null
  }
}

function readNow(full: string): Buffer | null {
  try {
    return fs.readFileSync(full)
  } catch {
    return null
  }
}

const lines = (text: string): string[] => {
  const all = text.replace(/\r\n/g, '\n').split('\n')
  if (all[all.length - 1] === '') all.pop()
  return all
}

// How many lines were added and removed. Counts lines, not their order: quick,
// and right for the numbers in a list (the editor shows the real changes).
export function countLines(before: string, after: string): { added: number; removed: number } {
  const seen = new Map<string, number>()
  for (const l of lines(before)) seen.set(l, (seen.get(l) ?? 0) + 1)
  let added = 0
  for (const l of lines(after)) {
    const n = seen.get(l) ?? 0
    if (n > 0) seen.set(l, n - 1)
    else added++
  }
  let removed = 0
  for (const n of seen.values()) removed += n
  return { added, removed }
}

async function list(dir: string): Promise<ChangedFile[]> {
  const changes = await listChanges(dir)
  const out: ChangedFile[] = []
  for (const c of changes) {
    const file: ChangedFile = { path: c.path, kind: c.kind, added: 0, removed: 0 }
    if (isSecret(c.path)) {
      file.secret = true
      out.push(file)
      continue
    }
    const before = c.kind === 'added' ? null : await headVersion(dir, c.path)
    const after = c.kind === 'removed' ? null : readNow(join(dir, c.path))
    if ((before && isBinary(before)) || (after && isBinary(after))) file.binary = true
    else if ((before?.length ?? 0) + (after?.length ?? 0) <= MAX_BYTES * 2) {
      const n = countLines(
        before ? Buffer.from(before).toString('utf8') : '',
        after ? after.toString('utf8') : ''
      )
      file.added = n.added
      file.removed = n.removed
    }
    out.push(file)
  }
  // Folders together, then by name, like a file list
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

async function versions(dir: string, path: string): Promise<FileVersions> {
  const changes = await listChanges(dir)
  const kind = changes.find((c) => c.path === path)?.kind ?? 'changed'
  const out: FileVersions = { path, kind, before: null, after: null }
  if (isSecret(path)) return { ...out, secret: true }
  const before = await headVersion(dir, path)
  const after = readNow(fileIn(dir, path))
  if ((before && isBinary(before)) || (after && isBinary(after))) return { ...out, binary: true }
  if ((before?.length ?? 0) > MAX_BYTES || (after?.length ?? 0) > MAX_BYTES)
    return { ...out, tooBig: true }
  out.before = before ? Buffer.from(before).toString('utf8') : null
  out.after = after ? after.toString('utf8') : null
  return out
}

// Edit: write the file, keeping its own line endings (Windows files stay CRLF)
function save(dir: string, path: string, text: string): void {
  if (isSecret(path)) throw new Error('Change keys in the Secrets block')
  const full = fileIn(dir, path)
  const old = readNow(full)
  const crlf = old ? old.includes('\r\n') : false
  const clean = text.replace(/\r\n/g, '\n')
  fs.writeFileSync(full, crlf ? clean.replace(/\n/g, '\r\n') : clean)
}

// Undo changes: the file goes back to how it was at the last save. Whatever is
// there now goes to the Recycle Bin first, so this can be taken back.
async function undo(dir: string, path: string): Promise<void> {
  if (isSecret(path)) throw new Error('Change keys in the Secrets block')
  const full = fileIn(dir, path)
  const before = await headVersion(dir, path)
  const now = readNow(full)
  if (now) await shell.trashItem(full)
  if (!before) return // a new file: in the Recycle Bin is undone
  // Like Git for Windows: text comes back with the line endings the file had
  let data = Buffer.from(before)
  if (!isBinary(data) && (now?.includes('\r\n') ?? process.platform === 'win32')) {
    data = Buffer.from(data.toString('utf8').replace(/\r?\n/g, '\r\n'))
  }
  fs.mkdirSync(resolve(full, '..'), { recursive: true })
  fs.writeFileSync(full, data)
}

// The person's own editor: VS Code or Cursor when one is installed, otherwise
// whatever Windows opens this kind of file with
function findEditor(): string | null {
  const names =
    process.platform === 'win32'
      ? ['code.cmd', 'cursor.cmd', 'code.exe', 'cursor.exe']
      : ['code', 'cursor']
  for (const name of names) {
    for (const d of (process.env.PATH ?? '').split(delimiter)) {
      if (!d) continue
      const p = join(d.replace(/^"|"$/g, ''), name)
      if (fs.existsSync(p)) return p
    }
  }
  return null
}

async function openInEditor(dir: string, path: string): Promise<string> {
  const full = fileIn(dir, path)
  const editor = findEditor()
  if (editor) {
    const cmd = editor.toLowerCase().endsWith('.cmd')
    // .cmd files need a shell; Windows file names can't contain quotes
    const child = spawn(cmd ? `"${editor}"` : editor, cmd ? ['-g', `"${full}"`] : ['-g', full], {
      detached: true,
      stdio: 'ignore',
      shell: cmd,
      windowsHide: true
    })
    child.on('error', () => void shell.openPath(full))
    child.unref()
    return editor.toLowerCase().includes('cursor') ? 'Cursor' : 'VS Code'
  }
  const failed = await shell.openPath(full)
  if (failed) throw new Error(failed)
  return 'your editor'
}

export function registerChangesIpc(): void {
  ipcMain.handle('changes:list', async (_e, folder: unknown) => {
    const dir = project(folder)
    if (!hasGit(dir)) return { noGit: true, files: [] as ChangedFile[] }
    return { noGit: false, files: await list(dir) }
  })
  ipcMain.handle('changes:file', (_e, folder: unknown, path: unknown) => {
    const dir = project(folder)
    return versions(dir, String(path))
  })
  ipcMain.handle('changes:save', (_e, folder: unknown, path: unknown, text: unknown) => {
    if (typeof text !== 'string') throw new Error('Nothing to save')
    save(project(folder), String(path), text)
  })
  ipcMain.handle('changes:undo', (_e, folder: unknown, path: unknown) =>
    undo(project(folder), String(path))
  )
  ipcMain.handle('changes:open-in-editor', (_e, folder: unknown, path: unknown) =>
    openInEditor(project(folder), String(path))
  )
  // Ask Claude about one file: the Claude panel opens and gets the question
  ipcMain.handle('changes:ask-claude', (_e, folder: unknown, path: unknown, question: unknown) => {
    const dir = project(folder)
    const file = relative(dir, fileIn(dir, path)).split(sep).join('/')
    const q = typeof question === 'string' && question.trim() ? question.trim().slice(0, 2000) : ''
    sendToClaude(
      dir,
      q
        ? `About ${file} (it has changes since my last save to GitHub): ${q}`
        : `Explain in plain words what changed in ${file} since my last save to GitHub, and whether anything looks wrong.`
    )
  })
}
