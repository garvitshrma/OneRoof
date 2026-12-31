import fs from 'fs'
import { basename, dirname, join } from 'path'
import git from 'isomorphic-git'
import { gitFs } from './git-fs'
import { quickAnswer } from './ai'
import { hasServer, serverCommitNote, ServerSaid } from './oneroof-server'

// Writes a commit message for the changes in a folder, like an editor's
// "write it for me" button. With an AI set up, the AI reads a short summary of
// the changes. Without one (or if it fails), simple rules name the files.
//
// What the AI sees: file names and the changed lines, with anything that looks
// like a key or password replaced by [hidden]. Secret files are never read.

export type Change = { path: string; kind: 'added' | 'changed' | 'removed' }

// Files whose contents never leave this computer, not even as a diff
const SECRET_FILE = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore)|id_rsa.*|credentials.*)$/i
// Files that change a lot but say little
const NOISY_FILE =
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|.*\.min\.(js|css)|.*\.map)$|(^|\/)(dist|build|out|\.next)\//i

const MAX_FILE_BYTES = 200_000
const MAX_LINES_PER_FILE = 25
const MAX_PROMPT_CHARS = 3500 // enough to see what a change is about, and half the cost

// --- Which files changed ---

// Same reading of git's status matrix as the push: [path, head, workdir, stage]
export async function listChanges(dir: string): Promise<Change[]> {
  const matrix = await git.statusMatrix({ fs: gitFs(dir), dir })
  const changes: Change[] = []
  for (const [path, head, workdir, stage] of matrix) {
    if (head === 1 && workdir === 1 && stage === 1) continue
    if (workdir === 0) changes.push({ path, kind: 'removed' })
    else changes.push({ path, kind: head === 0 ? 'added' : 'changed' })
  }
  return changes
}

// --- Rules: no AI needed ---

const VERB = { added: 'Add', changed: 'Update', removed: 'Remove' } as const

function nameList(names: string[]): string {
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

// The folder all the paths share, if any ("src/components")
function commonFolder(paths: string[]): string {
  const parts = paths.map((p) => dirname(p).split('/'))
  const first = parts[0]
  let n = 0
  while (n < first.length && first[n] !== '.' && parts.every((p) => p[n] === first[n])) n++
  return first.slice(0, n).join('/')
}

// Words that say nothing about what a change is about
const STOP = new Set(
  'a an the and or of to in on for with from by is it this that get set use default export const let var function return true false null undefined props data value values item items id ids key type types src index main app test tests file files new old update add remove make run handle on off async await import class style css html js jsx ts tsx json md'.split(
    ' '
  )
)

// "writeCommitMessage", "commit-message.ts", "github:suggest-message" -> words
function words(name: string): string[] {
  return name
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w))
}

// Names a change introduces: new functions, components, IPC channels, headings
const NAMED =
  /(?:function\s+|class\s+|(?:const|let)\s+|ipcMain\.handle\(['"]|^#{1,3}\s+)([A-Za-z][\w:-]{2,})/g

// The theme the changes share ("commit message"), if one stands out.
// Each file counts once per word. A word in a NEW file's name counts 3:
// new files are usually what the work is about.
export function findTopic(changes: Change[], addedLines: Map<string, string[]>): string | null {
  const score = new Map<string, number>()
  const nameOrder: string[][] = []
  for (const c of changes) {
    const fromName = words(basename(c.path))
    if (c.kind === 'added') nameOrder.push(fromName)
    const seen = new Set(fromName)
    for (const line of addedLines.get(c.path) ?? []) {
      for (const m of line.matchAll(NAMED)) for (const w of words(m[1])) seen.add(w)
    }
    for (const w of seen) {
      const weight = c.kind === 'added' && fromName.includes(w) ? 3 : 1
      score.set(w, (score.get(w) ?? 0) + weight)
    }
  }
  const top = [...score.entries()].sort((a, b) => b[1] - a[1])
  if (!top.length || top[0][1] < 3) return null // nothing stands out: no topic
  const [first, second] = top
  if (!second || second[1] < first[1] - 1) return first[0]
  // Two words that travel together, in the order a file name uses them
  const inName = nameOrder.find((n) => n.includes(first[0]) && n.includes(second[0]))
  if (inName)
    return inName.indexOf(first[0]) < inName.indexOf(second[0])
      ? `${first[0]} ${second[0]}`
      : `${second[0]} ${first[0]}`
  return second[1] >= 3 ? `${first[0]} ${second[0]}` : first[0]
}

export function ruleMessage(changes: Change[], topic: string | null = null): string {
  if (changes.length === 0) return 'Update from oneroof'
  const kinds = new Set(changes.map((c) => c.kind))
  const verb = kinds.size === 1 ? VERB[changes[0].kind] : 'Update'
  const names = changes.map((c) => basename(c.path))

  let what: string
  if (names.length <= 3) what = `${verb} ${nameList(names)}`
  else {
    // New files lead: they are usually the point of the change
    const added = changes.filter((c) => c.kind === 'added').map((c) => basename(c.path))
    const rest = changes.length - added.length
    const folder = commonFolder(changes.map((c) => c.path))
    if (added.length && added.length <= 2 && rest > 0)
      what = `Add ${nameList(added)} and update ${rest} other file${rest === 1 ? '' : 's'}`
    else if (folder) what = `${verb} ${changes.length} files in ${folder}`
    else what = `${verb} ${names[0]}, ${names[1]} and ${changes.length - 2} more files`
  }
  // Up to 3 files are named already; a topic helps only with more
  if (!topic || names.length <= 3) return what
  const label = topic[0].toUpperCase() + topic.slice(1)
  return `${label}: ${what[0].toLowerCase()}${what.slice(1)}`
}

// --- What changed inside the files (for the AI) ---

// Anything that looks like a key, token or password becomes [hidden]
const SECRET_PREFIX =
  /\b(sk-|sk_live_|pk_live_|ghp_|gho_|ghs_|github_pat_|rnd_|xox[abp]-|AKIA|AIza)[A-Za-z0-9_-]{8,}/g
const SECRET_ASSIGN =
  /((?:api[_-]?key|secret|token|passw(?:or)?d|private[_-]?key|auth)[\w-]*["']?\s*[:=]\s*)(["']?)[^\s"',;]{6,}\2/gi
const LONG_RANDOM = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g

export function hideSecrets(line: string): string {
  return line
    .replace(SECRET_PREFIX, '[hidden]')
    .replace(SECRET_ASSIGN, '$1[hidden]')
    .replace(LONG_RANDOM, '[hidden]')
}

function readText(buf: Uint8Array | Buffer | null): string | null {
  if (!buf || buf.length > MAX_FILE_BYTES) return null
  const text = Buffer.from(buf).toString('utf8')
  return text.includes('\u0000') ? null : text // binary file
}

// A rough line diff: lines only in the new file are "+", only in the old one "-".
// Good enough to tell what a change was about, and fast on any file size.
function roughDiff(before: string, after: string): string[] {
  const count = new Map<string, number>()
  const oldLines = before.split('\n').map((l) => l.trimEnd())
  const newLines = after.split('\n').map((l) => l.trimEnd())
  for (const l of oldLines) count.set(l, (count.get(l) ?? 0) + 1)
  const added: string[] = []
  for (const l of newLines) {
    const n = count.get(l) ?? 0
    if (n > 0) count.set(l, n - 1)
    else if (l.trim()) added.push(`+ ${l.trim()}`)
  }
  const removed: string[] = []
  for (const [l, n] of count) if (n > 0 && l.trim()) removed.push(`- ${l.trim()}`)
  return [...removed, ...added]
}

async function readHead(dir: string, path: string): Promise<string | null> {
  try {
    const oid = await git.resolveRef({ fs: gitFs(dir), dir, ref: 'HEAD' })
    const { blob } = await git.readBlob({ fs: gitFs(dir), dir, oid, filepath: path })
    return readText(blob)
  } catch {
    return null
  }
}

// New and changed code first, docs and config last: the code says what happened
function importance(c: Change): number {
  if (/\.(md|txt|json|ya?ml|toml|lock)$/i.test(c.path)) return 2
  if (/\.(css|scss|svg|png|jpe?g|ico)$/i.test(c.path)) return 1.5
  return c.kind === 'added' ? 0 : 1
}

type Described = { summary: string; addedLines: Map<string, string[]>; lines: number }

async function describeChanges(dir: string, changes: Change[]): Promise<Described> {
  const parts: string[] = []
  const addedLines = new Map<string, string[]>()
  let total = 0 // changed lines in all, counted before anything is cut
  // Every file gets a fair share of the space, so ten files are all seen
  const perFile = Math.max(250, Math.floor(MAX_PROMPT_CHARS / changes.length))
  let size = 0
  const ordered = [...changes].sort((a, b) => importance(a) - importance(b))
  for (const c of ordered) {
    let section = `${c.kind}: ${c.path}`
    if (c.kind !== 'removed' && !SECRET_FILE.test(c.path) && !NOISY_FILE.test(c.path)) {
      let after: string | null = null
      try {
        after = readText(fs.readFileSync(join(dir, c.path)))
      } catch {
        // unreadable: the name alone will do
      }
      if (after !== null) {
        const before = c.kind === 'changed' ? ((await readHead(dir, c.path)) ?? '') : ''
        const lines = roughDiff(before, after)
        total += lines.length
        addedLines.set(
          c.path,
          lines.filter((l) => l.startsWith('+ ')).map((l) => l.slice(2))
        )
        const shown: string[] = []
        let used = section.length
        for (const l of lines.slice(0, MAX_LINES_PER_FILE)) {
          const line = hideSecrets(l).slice(0, 160)
          if (used + line.length > perFile) break
          shown.push(line)
          used += line.length + 1
        }
        if (lines.length > shown.length) shown.push(`… ${lines.length - shown.length} more lines`)
        if (shown.length) section += '\n' + shown.join('\n')
      }
    }
    if (size + section.length > MAX_PROMPT_CHARS + 500) {
      parts.push(`${c.kind}: ${c.path}`) // out of room: the name alone
      continue
    }
    parts.push(section)
    size += section.length
  }
  return { summary: parts.join('\n\n'), addedLines, lines: total }
}

// --- The message ---

const SYSTEM = `You write the note saved with each change to a person's project, the way they would tell a friend what they just did.
Describe what the project or app can now do, or what got fixed, from the point of view of someone using it.
Plain everyday words. Never mention function names, variable names, file names, APIs, "UI", "flow", "integration" or other code words. No backticks.

First line: under 60 characters, starting with a verb like Add, Fix, Improve, Update or Remove.
Good: "Show prices in rupees on the menu page"  "Fix the menu not opening on phones"  "Add a contact form to the home page"
Bad: "Add formatPrice and CurrencyContext"  "Update UI components and checkout flow"

Only say what the changed lines show. Never guess at things you can't see in them, like how the page is ordered, how fast it is, or how it looks, and never pad a note with extra points.

The changes start with their size. A small change gets the first line and nothing else.
Only when it says the change is big, you may add a blank line and 2 or 3 short lines starting with "- ", each a different thing the changed lines really show, in the same plain words.
Good: "- Orders now show the delivery time"
Bad: "- Add deliveryEta field to OrderCard props"  "- The list now shows the newest first" (when nothing about the order changed)
Never copy these examples: describe the actual changes.

No quotes, no full stop at the end of the first line, no prefixes like "feat:", no emoji, nothing else.`

// Big enough for a few "- " lines under the first one? Several files AND a
// real amount of changed lines. A date fix across one file is one line of note.
export function isBigChange(files: number, lines: number): boolean {
  return files >= 4 && lines >= 20
}

function sizeLine(files: number, lines: number): string {
  const what = `${files} file${files === 1 ? '' : 's'}, ${lines} changed line${lines === 1 ? '' : 's'}`
  return isBigChange(files, lines)
    ? `Size: a big change (${what}). Add 2 or 3 "- " lines only if they say different things the changed lines show.`
    : `Size: a small change (${what}). Write only the first line, with no "- " lines.`
}

// Keeps the subject line (and any "- " bullets) and strips what models add
// around them. A small change keeps only the first line, whatever the AI sent.
function tidy(answer: string, allowBullets = true): string | null {
  const lines = answer
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```[a-z]*/gi, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  const line = lines[0]
  if (!line) return null
  const bullets = lines
    .slice(1)
    .filter((l) => /^[-*•]\s+\S/.test(l))
    .slice(0, 4)
    .map(
      (l) =>
        '- ' +
        l
          .replace(/^[-*•]\s+/, '')
          .replace(/`/g, '')
          .slice(0, 100)
    )
  const clean = line
    .replace(/`/g, '')
    .replace(/^(commit message:|message:)\s*/i, '')
    .replace(/^(feat|fix|chore|docs|style|refactor|test|perf)(\([^)]*\))?!?:\s*/i, '')
    .replace(/^["'`*]+|["'`*]+$/g, '')
    .replace(/\.$/, '')
    .trim()
  if (clean.length < 3) return null
  const capped = clean.length > 72 ? clean.slice(0, 71).trimEnd() + '…' : clean
  const subject = capped[0].toUpperCase() + capped.slice(1)
  return allowBullets && bullets.length ? `${subject}\n\n${bullets.join('\n')}` : subject
}

export type WrittenMessage = {
  message: string
  by: 'ai' | 'rules'
  // Why the AI didn't write it, in words for the person (rules only)
  why?: string
}

export async function writeCommitMessage(dir: string, changes: Change[]): Promise<WrittenMessage> {
  if (changes.length === 0) return { message: ruleMessage(changes), by: 'rules' }
  let described: Described = { summary: '', addedLines: new Map(), lines: 0 }
  let why: string
  try {
    described = await describeChanges(dir, changes)
    const big = isBigChange(changes.length, described.lines)
    // The size goes first, so the AI (here or on the oneroof server) knows
    // whether a note of one line is all this change needs
    const summary = `${sizeLine(changes.length, described.lines)}\n\n${described.summary}`
    // ONEROOF_IGNORE_AI_KEY=1 tests the oneroof server even with an AI key set up
    let answer = process.env.ONEROOF_IGNORE_AI_KEY
      ? null
      : await quickAnswer(SYSTEM, `Changes:\n\n${summary}`)
    // No AI key of their own: the oneroof server writes it, when it's set up
    if (answer === null && hasServer()) answer = await serverCommitNote(summary)
    if (answer === null) why = 'No AI is set up, so the note comes from file names'
    else {
      const message = tidy(answer, big)
      if (message) return { message, by: 'ai' }
      why = 'The AI sent an empty answer, so the note comes from file names'
    }
  } catch (err) {
    // Rate limit, slow network, wrong key: the rules still give a useful message
    why =
      err instanceof ServerSaid
        ? `${err.message.replace(/\.?\s*(Try again later\.?)?$/i, '')}, so the note comes from file names`
        : `The AI couldn't write it (${(err as Error).message}), so the note comes from file names`
  }
  const topic = findTopic(changes, described.addedLines)
  return { message: ruleMessage(changes, topic), by: 'rules', why }
}
