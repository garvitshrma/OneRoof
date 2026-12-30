import fs from 'fs'
import { homedir } from 'os'
import { join, relative, resolve, sep } from 'path'

// The file system oneroof's git (isomorphic-git) sees, with Git's line-ending
// rule. Git for Windows converts Windows line endings (CRLF) to LF when it
// saves text files (core.autocrlf), so every editor's CRLF doesn't look like a
// change to every line. isomorphic-git doesn't do that by itself, which made
// whole repos look rewritten ("+7964 -7964") with no real change.
//
// So: when git reads a text file from the project (not from .git), CRLF is
// read as LF. Files are never changed on disk. Binary files (a zero byte in
// the first 8000, like Git checks) and Windows scripts stay as they are.

type Mode = 'lf' | 'raw'

function readGitConfigValue(text: string, section: string, key: string): string | null {
  let inSection = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    const head = /^\[([^\]\s]+)(?:\s+"[^"]*")?\]$/.exec(line)
    if (head) {
      inSection = head[1].toLowerCase() === section
      continue
    }
    if (!inSection) continue
    const m = /^([A-Za-z0-9-]+)\s*=\s*(.*)$/.exec(line)
    if (m && m[1].toLowerCase() === key) return m[2].trim().toLowerCase()
  }
  return null
}

function configValue(file: string): string | null {
  try {
    return readGitConfigValue(fs.readFileSync(file, 'utf8'), 'core', 'autocrlf')
  } catch {
    return null
  }
}

// What core.autocrlf says, from the repo, the user, then the system, like Git
function modeFor(dir: string): Mode {
  const places = [
    join(dir, '.git', 'config'),
    join(homedir(), '.gitconfig'),
    join(homedir(), '.config', 'git', 'config'),
    ...(process.platform === 'win32'
      ? [
          join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'etc', 'gitconfig'),
          join(process.env.ProgramData ?? 'C:\\ProgramData', 'Git', 'config')
        ]
      : ['/etc/gitconfig'])
  ]
  for (const p of places) {
    const v = configValue(p)
    if (v === 'true' || v === 'input') return 'lf'
    if (v === 'false') return 'raw'
  }
  // Nothing set: on Windows do what Git for Windows does by default (LF in the
  // repo, which is also what Vercel's and Render's Linux machines expect)
  return process.platform === 'win32' ? 'lf' : 'raw'
}

const KEEP_CRLF = /\.(bat|cmd|ps1|sln|vcxproj|reg)$/i

function isText(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false
  return true
}

function toLf(buf: Buffer): Buffer {
  if (buf.indexOf(13) < 0) return buf // no \r at all
  const out = Buffer.allocUnsafe(buf.length)
  let j = 0
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10) continue // drop the \r of \r\n
    out[j++] = buf[i]
  }
  return out.subarray(0, j)
}

const cache = new Map<string, { mode: Mode; at: number }>()

// An fs for isomorphic-git, for the project in `dir`
export function gitFs(dir: string): typeof fs {
  const root = resolve(dir)
  let entry = cache.get(root)
  if (!entry || Date.now() - entry.at > 30_000) {
    entry = { mode: modeFor(root), at: Date.now() }
    cache.set(root, entry)
  }
  if (entry.mode === 'raw') return fs
  const gitDir = join(root, '.git') + sep

  const inWorktree = (p: unknown): boolean => {
    if (typeof p !== 'string') return false
    const full = resolve(p)
    if (!full.startsWith(root + sep)) return false
    if ((full + sep).startsWith(gitDir)) return false
    return !KEEP_CRLF.test(relative(root, full))
  }

  const readFile = async (
    path: fs.PathLike,
    options?: BufferEncoding | { encoding?: BufferEncoding | null } | null
  ): Promise<Buffer | string> => {
    const data = (await fs.promises.readFile(path)) as Buffer
    const out = inWorktree(path) && isText(data) ? toLf(data) : data
    const enc = typeof options === 'string' ? options : options?.encoding
    return enc ? out.toString(enc) : out
  }

  // Everything else as it is; only reading project files changes
  const promises = { ...fs.promises, readFile } as unknown as typeof fs.promises
  return { ...fs, promises } as typeof fs
}

// True when the only difference between two versions is line endings
export function sameExceptLineEndings(a: Buffer | Uint8Array, b: Buffer | Uint8Array): boolean {
  return toLf(Buffer.from(a)).equals(toLf(Buffer.from(b)))
}
