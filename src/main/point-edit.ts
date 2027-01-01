import { readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { extname, join, relative, resolve, sep } from 'path'
import { codeAnswer } from './ai'
import type { Candidate, PointSelection } from './point'

// oneroof's own AI makes the change from Point and change.
//
// 1. Find the files the circled elements come from (a source label, or a search
//    for their id, classes and text)
// 2. Ask the AI for small edits: "find this exact text, replace it with this"
// 3. Check every edit (its text must appear exactly once) before writing
// 4. Keep the originals, so one click undoes it

const CODE_EXT = new Set([
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.vue',
  '.svelte',
  '.astro'
])
const SKIP_DIR = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.vercel',
  '.cache',
  'coverage',
  'vendor',
  '__pycache__',
  'venv',
  '.venv'
])
const MAX_FILES = 3000
const MAX_FILE_BYTES = 300_000
// Sized for Groq's free tier: 8K tokens a minute, counting the question AND the
// room kept for the answer. Code is about 3 characters per token, so ~10K
// characters of code (~3.5K tokens) plus the instructions and a 1.8K-token
// answer stays under it. If it's still too big, a second try sends only the
// parts of the files around the circled elements.
const BUDGETS = [10_000, 4_500]

// A folder with its own package.json (or pyproject) inside the project is a
// separate project, like an old copy or a template: never search it
function isOtherProject(dir: string, root: string): boolean {
  if (resolve(dir) === resolve(root)) return false
  for (const marker of ['package.json', 'pyproject.toml', 'manage.py']) {
    try {
      if (statSync(join(dir, marker)).isFile()) return true
    } catch {
      /* not here */
    }
  }
  return false
}

function listCodeFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    if (isOtherProject(dir, root)) return
    if (out.length >= MAX_FILES) return
    let entries: import('fs').Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name.startsWith('.') && e.name !== '.') {
        if (e.isDirectory()) continue
      }
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIR.has(e.name)) walk(full)
      } else if (CODE_EXT.has(extname(e.name).toLowerCase()) && !/\.min\./.test(e.name)) {
        try {
          if (statSync(full).size <= MAX_FILE_BYTES) out.push(full)
        } catch {
          /* unreadable */
        }
      }
    }
  }
  walk(root)
  return out
}

// What to look for in the files, from the circled elements
function searchTerms(cands: Candidate[]): Array<{ term: string; weight: number }> {
  const terms: Array<{ term: string; weight: number }> = []
  cands.slice(0, 6).forEach((c, i) => {
    const w = 6 - i // the likeliest elements count most
    if (c.id) terms.push({ term: c.id, weight: w * 3 })
    for (const cls of c.classes ?? []) terms.push({ term: cls, weight: w })
    if (c.text && c.text.length >= 4) terms.push({ term: c.text.slice(0, 40), weight: w * 2 })
  })
  return terms
}

// "src/App.jsx:42" -> the file, if it's inside the project
function sourceFile(root: string, source: string | undefined): string | null {
  if (!source) return null
  const path = source.replace(/:\d+(:\d+)?$/, '')
  const full = resolve(root, path)
  if (!full.startsWith(resolve(root) + sep)) return null
  try {
    return statSync(full).isFile() ? full : null
  } catch {
    return null
  }
}

// The page's loaded files, as paths on disk inside the project.
// "/src/App.jsx?t=123" (a URL path) and "C:/proj/src/a.css" (Vite's id) both work.
// Windows paths: "c:/x" from Vite and "C:\\x" on disk are the same file
const samePrefix = (path: string, base: string): boolean =>
  process.platform === 'win32'
    ? path.toLowerCase().startsWith(base.toLowerCase())
    : path.startsWith(base)

function loadedOnDisk(root: string, loaded: string[]): Set<string> {
  const base = resolve(root)
  const out = new Set<string>()
  for (const item of loaded) {
    const clean = item.replace(/[?#].*$/, '').replace(/^\/@fs\//, '/')
    const tries = /^[A-Za-z]:[\\/]|^\/(?:Users|home|mnt)\//.test(clean)
      ? [resolve(clean)]
      : [resolve(base, '.' + clean), resolve(base, 'public', '.' + clean)]
    for (const full of tries) {
      if (!samePrefix(full, base + sep)) continue
      try {
        const st = statSync(full)
        if (st.isFile()) out.add(full)
        else if (st.isDirectory() && statSync(join(full, 'index.html')).isFile()) {
          out.add(join(full, 'index.html'))
        }
      } catch {
        /* not a file here */
      }
    }
  }
  return out
}

function pickFiles(root: string, cands: Candidate[], loaded: string[]): string[] {
  const used = loadedOnDisk(root, loaded)
  const scores = new Map<string, number>()
  for (const c of cands) {
    const f = sourceFile(root, c.source)
    if (f) scores.set(f, (scores.get(f) ?? 0) + 1000)
  }
  const terms = searchTerms(cands)
  // When the page told us which files it uses, only those are candidates:
  // old copies and unused files elsewhere in the folder are never touched
  const pool = used.size
    ? [...used].filter((f) => CODE_EXT.has(extname(f).toLowerCase()))
    : listCodeFiles(root)
  console.log(
    `[point] ${loaded.length} loaded by the page, ${used.size} found on disk; choosing from ${pool.length} files`
  )
  for (const file of pool) {
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    let score = 0
    for (const { term, weight } of terms) if (text.includes(term)) score += weight
    if (score > 0) scores.set(file, (scores.get(file) ?? 0) + score)
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([f]) => f)
}

// The lines that source labels say made the circled elements, in one file
function labelledLines(root: string, file: string, cands: Candidate[]): number[] {
  const out: number[] = []
  for (const c of cands) {
    const m = c.source?.match(/:(\d+)(?::\d+)?$/)
    if (m && sourceFile(root, c.source) === file) out.push(Number(m[1]))
  }
  return out
}

// A file as the AI sees it: whole if small, otherwise the parts around the
// matches, and around the exact lines that source labels point to
function fileForAi(
  text: string,
  terms: string[],
  whole: number,
  around: number,
  focus: number[] = []
): string {
  if (text.length <= whole) return text
  const lines = text.split('\n')
  const keep = new Set<number>()
  for (const line of focus) {
    const i = line - 1
    for (let j = Math.max(0, i - around * 2); j <= Math.min(lines.length - 1, i + around * 2); j++)
      keep.add(j)
  }
  lines.forEach((line, i) => {
    if (terms.some((t) => line.includes(t))) {
      for (let j = Math.max(0, i - around); j <= Math.min(lines.length - 1, i + around); j++)
        keep.add(j)
    }
  })
  if (!keep.size) return text.slice(0, whole)
  const parts: string[] = []
  let last = -2
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i !== last + 1) parts.push('… (part of the file left out) …')
    parts.push(lines[i])
    last = i
  }
  return parts.join('\n')
}

const SYSTEM = `You change the source code of a web project. The person pointed at part of their live site and said what to change.

Reply in exactly this format and nothing else:

SUMMARY: one short sentence saying what you changed, in plain words
FILE: path/as/given
<<<<<<< FIND
exact text copied from that file
=======
the new text
>>>>>>> REPLACE

Rules:
- Use one FILE block per edit. Several edits are fine.
- FIND must be copied exactly from the file shown, spaces included, and must appear only once in it. Keep it short: just the lines you change, plus a line around them if needed to make it unique.
- Change as little as possible. Don't touch anything the request isn't about.
- If a class or style is shared with other elements, don't change it for all of them: target this element (its id, or add a class or a more specific rule).
- Keep the project's style: same indentation, quotes and naming.
- REPLACE must be complete, working code. Never write placeholders such as "existing styles", "...", "rest of the code" or "unchanged".
- Keep every { } ( ) [ ] balanced: don't add or drop a closing bracket.
- If you can't make the change safely, reply only: CANNOT: the reason, in plain words.`

function describe(c: Candidate, i: number): string {
  const name = `<${c.tag}${c.id ? ` id="${c.id}"` : ''}${c.classes ? ` class="${c.classes.join(' ')}"` : ''}>`
  return `${i + 1}. ${name}${c.text ? ` text "${c.text}"` : ''}${c.source ? ` (source ${c.source})` : ''}
   now: ${c.style.fontSize} ${c.style.fontWeight}, colour ${c.style.color}, background ${c.style.background}, padding ${c.style.padding}
   html: ${c.html}`
}

type Edit = { file: string; find: string; replace: string }

function parseEdits(answer: string): { summary: string; edits: Edit[]; cannot?: string } {
  const clean = answer.replace(/<think>[\s\S]*?<\/think>/gi, '')
  const cannot = clean.match(/^\s*CANNOT:\s*(.+)$/im)
  const summary = clean.match(/^\s*SUMMARY:\s*(.+)$/im)?.[1].trim() ?? ''
  const edits: Edit[] = []
  const re =
    /FILE:\s*(.+?)\s*\n+<{5,}\s*FIND\s*\n([\s\S]*?)\n={5,}\s*\n([\s\S]*?)\n?>{5,}\s*REPLACE/g
  for (const m of clean.matchAll(re)) {
    edits.push({ file: m[1].trim().replace(/^`|`$/g, ''), find: m[2], replace: m[3] })
  }
  return { summary, edits, cannot: !edits.length && cannot ? cannot[1].trim() : undefined }
}

// An edit that would damage the file: brackets thrown off balance, or real code
// swapped for a placeholder (small models sometimes do this)
const PLACEHOLDER =
  /existing (styles|code|rules|content)|rest of (the )?(code|file|styles)|\.\.\.\s*(existing|rest|unchanged)|\/\*\s*\.\.\.\s*\*\/|\/\/\s*\.\.\./i

function balance(text: string): string {
  const count = (c: string): number => text.split(c).length - 1
  return [count('{') - count('}'), count('(') - count(')'), count('[') - count(']')].join(',')
}

// Quotes left open in a line of code, like  lastName: 'Sharma',Sharma',
// (text in HTML or JSX can have apostrophes, so only lines that look like code count)
const CODE_LINE = /^\s*([\w$.]+\s*[:=]|(const|let|var|import|export|return)\b|[\w$.]+\(|['"`])/
function openQuotes(text: string): number {
  let open = 0
  for (const line of text.split('\n')) {
    if (!CODE_LINE.test(line)) continue
    let inside: string | null = null
    for (let i = 0; i < line.length; i++) {
      const c = line[i]
      if (c === '\\') {
        i++ // an escaped character
      } else if (inside) {
        if (c === inside) inside = null
      } else if (c === "'" || c === '"' || c === '`') {
        inside = c
      } else if (c === '/' && line[i + 1] === '/') {
        break // a comment: the rest of the line doesn't count
      }
    }
    // A template string (`) may go on over lines; ' and " may not
    if (inside && inside !== '`') open++
  }
  return open
}

export function looksBroken(find: string, replace: string): boolean {
  if (balance(find) !== balance(replace)) return true
  if (openQuotes(replace) > openQuotes(find)) return true
  if (PLACEHOLDER.test(replace) && !PLACEHOLDER.test(find)) return true
  return false
}

// --- Undo: the files as they were before each change (last 5) ---

type Backup = { files: Array<{ path: string; text: string }>; summary: string }
const undoStack: Backup[] = []

export function canUndo(): boolean {
  return undoStack.length > 0
}

export function undoLast(): string[] {
  const b = undoStack.pop()
  if (!b) return []
  for (const f of b.files) writeFileSync(f.path, f.text)
  return b.files.map((f) => f.path)
}

export type EditResult = { summary: string; files: string[] }

export async function applyWithAi(sel: PointSelection): Promise<EditResult> {
  if (!sel.folder) throw new Error('Open the preview from a project to make changes')
  const root = resolve(sel.folder)
  const files = pickFiles(root, sel.candidates, sel.loaded ?? [])
  if (!files.length) throw new Error("Couldn't find which file this part of the site comes from")

  const terms = searchTerms(sel.candidates).map((t) => t.term)
  // Only lines that mention the circled elements' id or classes count for excerpts
  const narrow = terms.filter((t) => t.length >= 3)

  const build = (budget: number): { user: string; shown: Map<string, string> } => {
    const shown = new Map<string, string>() // relative path -> full path
    const blocks: string[] = []
    let total = 0
    for (const full of files) {
      const rel = relative(root, full).split(sep).join('/')
      const text = readFileSync(full, 'utf8')
      const around = budget > 6000 ? 12 : 6
      const focus = labelledLines(root, full, sel.candidates)
      // A source label is exact: then the search terms only add noise
      let view = fileForAi(text, focus.length ? [] : narrow, budget, around, focus)
      if (view.length > budget - total) view = view.slice(0, Math.max(0, budget - total))
      if (!view && blocks.length) break
      total += view.length
      shown.set(rel, full)
      blocks.push(`=== FILE: ${rel} ===\n${view}`)
      if (total >= budget) break
    }
    const user = [
      `Request: "${sel.request}"`,
      '',
      'Elements inside the circle the person drew, most likely first:',
      ...sel.candidates.slice(0, budget > 6000 ? 6 : 3).map(describe),
      '',
      'Files:',
      ...blocks
    ].join('\n')
    return { user, shown }
  }

  let answer = ''
  let shown = new Map<string, string>()
  for (const [i, budget] of BUDGETS.entries()) {
    const prompt = build(budget)
    shown = prompt.shown
    try {
      answer = await codeAnswer(SYSTEM, prompt.user)
      break
    } catch (err) {
      const tooBig = /too large|reduce your message|context length|tokens per minute/i.test(
        (err as Error).message
      )
      if (!tooBig || i === BUDGETS.length - 1) {
        throw new Error(
          tooBig
            ? "This part of the site is in a file too big for the AI's free limit. Try circling something smaller, or use a bigger AI plan"
            : (err as Error).message,
          { cause: err }
        )
      }
    }
  }

  const { summary, edits, cannot } = parseEdits(answer)
  if (cannot) throw new Error(cannot)
  if (!edits.length) throw new Error("The AI didn't suggest a change it could make")

  // Check every edit first; write only if all of them fit
  const next = new Map<string, string>()
  for (const e of edits) {
    const full = shown.get(e.file) ?? shown.get(e.file.replace(/^\.?\//, ''))
    if (!full) throw new Error(`The AI tried to change a file it wasn't shown (${e.file})`)
    const current = next.get(full) ?? readFileSync(full, 'utf8')
    const count = current.split(e.find).length - 1
    if (count !== 1) {
      throw new Error(
        count === 0
          ? `The AI's change didn't match ${e.file} exactly, so nothing was changed`
          : `The AI's change matched ${e.file} in more than one place, so nothing was changed`
      )
    }
    if (looksBroken(e.find, e.replace)) {
      throw new Error(
        `The AI's change to ${e.file} looked broken, so nothing was changed. Try again, or describe it differently`
      )
    }
    next.set(
      full,
      current.replace(e.find, () => e.replace)
    )
  }

  undoStack.push({
    files: [...next.keys()].map((path) => ({ path, text: readFileSync(path, 'utf8') })),
    summary
  })
  if (undoStack.length > 5) undoStack.shift()
  for (const [path, text] of next) writeFileSync(path, text)

  return {
    summary: summary || 'Changed it',
    files: [...next.keys()].map((f) => relative(root, f).split(sep).join('/'))
  }
}
