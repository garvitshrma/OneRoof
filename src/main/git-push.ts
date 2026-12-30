import { app, ipcMain } from 'electron'
import fs from 'fs'
import { join, resolve } from 'path'
import git from 'isomorphic-git'
import { gitFs, sameExceptLineEndings } from './git-fs'
import gitHttp from 'isomorphic-git/http/node'
import { Agent } from 'https'
import { getToken } from './github'
import { isPickedFolder } from './folders'
import { listChanges, writeCommitMessage, type Change } from './commit-message'

// --- Types shared with the renderer ---

export type PushRequest = {
  nodeId: string
  folderPath: string
  repoName: string
  description?: string
  visibility: 'private' | 'public'
  message?: string // commit message; a default is used if empty
  noteByOneroof?: boolean // the message came from "Write it for me" (maybe edited)
}

export type PushResult = {
  repoUrl: string
  fullName: string
  filesChanged: number
  branch: string
  commitSha: string
  message?: string // the commit message used, when there was a new commit
  messageNote?: string // set when oneroof wrote it from file names, saying why
}

type Report = (message: string) => void

// Commit messages come from the user or the AI: trim, cap, and drop control characters
/* eslint-disable no-control-regex */
function cleanMessage(message?: string): string | null {
  if (typeof message !== 'string') return null
  const clean = message
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 500)
  return clean || null
}
/* eslint-enable no-control-regex */

// --- Credit oneroof in commits it helped write ---

// oneroof's own GitHub account. Its no-reply address makes GitHub show the
// oneroof logo next to the person on commits it co-wrote.
const ONEROOF_COAUTHOR = 'Co-authored-by: oneroof <375214382+tryoneroof@users.noreply.github.com>'

const creditFile = (): string => join(app.getPath('userData'), 'commit-settings.json')

function creditOn(): boolean {
  try {
    return JSON.parse(fs.readFileSync(creditFile(), 'utf8')).credit !== false
  } catch {
    return true // on unless the person turned it off
  }
}

function withCredit(message: string): string {
  return creditOn() ? `${message}\n\n${ONEROOF_COAUTHOR}` : message
}

// GitHub's rules for repo names (letters, numbers, . _ -)
const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/

// Always keep these out of GitHub (secrets and huge generated folders)
const MUST_IGNORE = ['node_modules/', '.env', '.env.local', '.DS_Store']

// --- Small GitHub API helper ---

function gh(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'oneroof',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.body ? { 'Content-Type': 'application/json' } : {})
    }
  })
}

const normalizeUrl = (url: string): string =>
  url
    .trim()
    .toLowerCase()
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')

// --- Step 1: get the repo on GitHub (create it, or safely reuse it on a retry) ---

async function getOrCreateRepo(
  token: string,
  owner: string,
  req: PushRequest,
  localOriginUrl: string | null
): Promise<{ htmlUrl: string; cloneUrl: string; fullName: string }> {
  const created = await gh(token, '/user/repos', {
    method: 'POST',
    body: JSON.stringify({
      name: req.repoName,
      description: req.description || undefined,
      private: req.visibility === 'private',
      auto_init: false
    })
  })
  if (created.ok) {
    const r = await created.json()
    return { htmlUrl: r.html_url, cloneUrl: r.clone_url, fullName: r.full_name }
  }

  // 422 = a repo with this name already exists. Reuse it only if that's safe (idempotency).
  if (created.status === 422) {
    const existing = await gh(token, `/repos/${owner}/${req.repoName}`)
    if (existing.ok) {
      const r = await existing.json()
      const linkedToThisFolder =
        localOriginUrl !== null && normalizeUrl(localOriginUrl) === normalizeUrl(r.clone_url)
      // GitHub answers 409 for "this repository is empty"
      const isEmpty =
        (await gh(token, `/repos/${owner}/${req.repoName}/commits?per_page=1`)).status === 409
      if (linkedToThisFolder || isEmpty) {
        return { htmlUrl: r.html_url, cloneUrl: r.clone_url, fullName: r.full_name }
      }
      throw new Error(
        `You already have a repo called "${req.repoName}" with code in it. Pick a different name.`
      )
    }
  }

  const body = await created.json().catch(() => ({}))
  throw new Error(body.message ? `GitHub: ${body.message}` : `GitHub refused (${created.status})`)
}

// --- Step 2 helper: make sure secrets and node_modules never get pushed ---

// .env, .env.local, backend/.env.production… but not .env.example and friends
const isKeyFile = (path: string): boolean => {
  const name = path.split('/').pop() ?? ''
  return /^\.env(\..+)?$/i.test(name) && !/\.(example|sample|template|dist|defaults?)$/i.test(name)
}

// Git only reads .gitignore as UTF-8. One saved from PowerShell (echo > .gitignore)
// is UTF-16, so Git ignores none of it (and keys in .env end up on GitHub).
// Read it whatever it is and write it back as plain UTF-8.
function readGitignore(file: string): { text: string; fixed: boolean } {
  if (!fs.existsSync(file)) return { text: '', fixed: false }
  const buf = fs.readFileSync(file)
  const utf16 =
    buf.includes(0) || (buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)
  const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
  if (!utf16 && !bom) return { text: buf.toString('utf8'), fixed: false }
  // UTF-16 of plain text is each letter and a zero byte: drop the zeros and the
  // byte-order marks (this also mends a file that's half UTF-16, half UTF-8)
  const bytes = Buffer.from(buf.filter((b) => b !== 0))
  const text = bytes
    .toString('utf8')
    .replace(/^(\uFFFD|\uFEFF|ÿþ|þÿ)+/u, '')
    .replace(/[\uFFFD\uFEFF]/gu, '')
  return { text, fixed: true }
}

function ensureGitignore(dir: string): void {
  const file = join(dir, '.gitignore')
  const read = readGitignore(file)
  // A mended file keeps the person's own line endings style simple: LF
  const existing = read.fixed ? read.text.replace(/\r\n/g, '\n') : read.text
  const lines = new Set(existing.split(/\r?\n/).map((l) => l.trim().replace(/\/$/, '')))
  const missing = MUST_IGNORE.filter((entry) => !lines.has(entry.replace(/\/$/, '')))
  if (missing.length === 0) {
    if (read.fixed) fs.writeFileSync(file, existing)
    return
  }
  const prefix = existing && !existing.endsWith('\n') ? '\n' : ''
  const header = existing ? '\n# Added by oneroof\n' : '# Added by oneroof\n'
  fs.writeFileSync(file, existing + prefix + header + missing.join('\n') + '\n')
}

// Git's own connection to GitHub. Node's default one drops a connection that's
// been quiet for 5 seconds, and GitHub can easily take longer than that to
// answer while it takes in a push, which showed up as "Request timed out".
// No idle limit here: a push waits for GitHub as long as GitHub is working.
const gitAgent = new Agent({ keepAlive: true })
const http = {
  request: (req: Parameters<typeof gitHttp.request>[0]) =>
    gitHttp.request({ ...req, agent: gitAgent })
}

// GitHub may have commits this folder doesn't: a README edited on github.com,
// or a push from another computer. Bring them in first, the way `git pull`
// would, so the push can go on top. Stop only when both sides changed the same
// lines, and say which files, since that needs a person to decide.
async function bringInGithubChanges(
  dir: string,
  branch: string,
  token: string,
  author: { name: string; email: string },
  report: Report
): Promise<number> {
  const onAuth = (): { username: string; password: string } => ({
    username: 'x-access-token',
    password: token
  })
  try {
    await git.fetch({
      fs: gitFs(dir),
      http,
      dir,
      remote: 'origin',
      ref: branch,
      singleBranch: true,
      tags: false,
      onAuth
    })
  } catch (err) {
    // A brand-new repo has no branch on GitHub yet: nothing to bring in
    if (
      /NotFoundError|could not find|not found|empty/i.test(
        `${(err as Error)?.name} ${(err as Error)?.message}`
      )
    )
      return 0
    throw err
  }
  let theirs: string
  try {
    theirs = await git.resolveRef({ fs: gitFs(dir), dir, ref: `refs/remotes/origin/${branch}` })
  } catch {
    return 0
  }
  const ours = await git.resolveRef({ fs: gitFs(dir), dir, ref: branch })
  if (ours === theirs) return 0
  // This folder is simply ahead of GitHub: a plain push
  if (await git.isDescendent({ fs: gitFs(dir), dir, oid: ours, ancestor: theirs, depth: -1 }))
    return 0

  report('Bringing in changes made on GitHub…')
  const changed = await git
    .walk({
      fs: gitFs(dir),
      dir,
      trees: [git.TREE({ ref: ours }), git.TREE({ ref: theirs })],
      map: async (path, [a, b]) => {
        if (path === '.') return undefined
        if ((await a?.type()) === 'tree' || (await b?.type()) === 'tree') return undefined
        return (await a?.oid()) !== (await b?.oid()) ? path : undefined
      }
    })
    .then((list: unknown[]) => list.filter(Boolean).length)
    .catch(() => 0)
  try {
    await git.merge({
      fs: gitFs(dir),
      dir,
      ours: branch,
      theirs: `remotes/origin/${branch}`,
      author,
      message: 'Bring in changes from GitHub'
    })
  } catch (err) {
    const e = err as { code?: string; message?: string; data?: { filepaths?: string[] } }
    if (e.code === 'MergeConflictError' || /conflict/i.test(e.message ?? '')) {
      const files = e.data?.filepaths?.slice(0, 3).join(', ')
      throw new Error(
        `GitHub and this computer both changed the same lines${files ? ` in ${files}` : ''}. ` +
          'Combine them in your editor (or undo one side on GitHub), then save again. Nothing was uploaded.',
        { cause: err }
      )
    }
    throw err
  }
  // Put GitHub's changes into the folder too, so the files match what's saved
  await git.checkout({ fs: gitFs(dir), dir, ref: branch })
  return changed
}

// --- The whole push, step by step ---

async function pushToGithub(req: PushRequest, report: Report): Promise<PushResult> {
  const dir = resolve(req.folderPath)
  const token = getToken()
  if (!token) throw new Error('Please sign in to GitHub first')
  if (!REPO_NAME.test(req.repoName)) {
    throw new Error('Repo names can only use letters, numbers, dots, dashes and underscores')
  }

  report('Checking your GitHub account…')
  const userRes = await gh(token, '/user')
  if (!userRes.ok) {
    // 401 means GitHub no longer accepts the token: it was revoked, or replaced
    // (GitHub keeps only the 10 newest sign-ins per person for an app).
    // Anything else is temporary, so don't send people to sign in again for it.
    if (userRes.status === 401)
      throw new Error('GitHub no longer accepts your sign-in. Please sign in to GitHub again.')
    if (userRes.status === 403 || userRes.status === 429)
      throw new Error('GitHub is limiting requests right now. Try again in a few minutes.')
    throw new Error(`GitHub didn't answer properly (${userRes.status}). Try again in a minute.`)
  }
  const user = await userRes.json()
  const owner: string = user.login

  // Look at the folder first, so we never create a GitHub repo we can't use
  const isRepo = fs.existsSync(join(dir, '.git'))
  let originUrl: string | null = null
  if (isRepo) {
    const remotes = await git.listRemotes({ fs: gitFs(dir), dir })
    originUrl = remotes.find((r) => r.remote === 'origin')?.url ?? null
    const expected = `https://github.com/${owner}/${req.repoName}`
    if (originUrl && normalizeUrl(originUrl) !== normalizeUrl(expected)) {
      throw new Error(`This folder is already connected to another repo: ${originUrl}`)
    }
  }

  report('Creating the repo on GitHub…')
  const repo = await getOrCreateRepo(token, owner, req, originUrl)

  report('Preparing your folder…')
  if (!isRepo) await git.init({ fs: gitFs(dir), dir, defaultBranch: 'main' })
  ensureGitignore(dir)

  report('Collecting your files…')
  const matrix = await git.statusMatrix({ fs: gitFs(dir), dir })
  const toAdd: string[] = []
  const toRemove: string[] = []
  const changes: Change[] = []
  const untracked: string[] = [] // key files taken out of GitHub
  for (const [filepath, head, workdir, stage] of matrix) {
    // Key files never go to GitHub. One that's there already is taken out of
    // the repo (it stays on this computer); a new one is never added.
    if (isKeyFile(filepath)) {
      if (head === 1) {
        toRemove.push(filepath)
        untracked.push(filepath)
        changes.push({ path: filepath, kind: 'removed' })
      }
      continue
    }
    if (head === 1 && workdir === 1 && stage === 1) continue // unchanged
    if (workdir === 0) toRemove.push(filepath)
    else toAdd.push(filepath)
    changes.push({
      path: filepath,
      kind: workdir === 0 ? 'removed' : head === 0 ? 'added' : 'changed'
    })
  }
  // Changed only in line endings (from before oneroof read them like Git does):
  // not a change worth describing
  const lineEndingsOnly = new Set<string>()
  const headOid = await git.resolveRef({ fs: gitFs(dir), dir, ref: 'HEAD' }).catch(() => null)
  if (headOid) {
    for (const c of changes) {
      if (c.kind !== 'changed') continue
      try {
        const { blob } = await git.readBlob({ fs, dir, oid: headOid, filepath: c.path })
        if (sameExceptLineEndings(blob, fs.readFileSync(join(dir, c.path))))
          lineEndingsOnly.add(c.path)
      } catch {
        /* can't compare: treat it as a real change */
      }
    }
  }
  if (toAdd.length) await git.add({ fs: gitFs(dir), dir, filepath: toAdd, parallel: true })
  // Out of the repo only: git.remove never deletes the file on this computer
  for (const filepath of toRemove) await git.remove({ fs: gitFs(dir), dir, filepath })
  const filesChanged = toAdd.length + toRemove.length
  const realChanges = changes.filter((c) => !lineEndingsOnly.has(c.path))

  const hasCommits = await git
    .resolveRef({ fs: gitFs(dir), dir, ref: 'HEAD' })
    .then(() => true)
    .catch(() => false)

  const author = {
    name: user.name || owner,
    email: `${user.id}+${owner}@users.noreply.github.com`
  }
  let message: string | undefined
  let messageNote: string | undefined
  if (filesChanged > 0) {
    // No note from the person: oneroof writes one from what changed
    message = cleanMessage(req.message) ?? undefined
    // oneroof gets credit only for notes it wrote (a typed note is the person's alone)
    let byOneroof = !message || req.noteByOneroof === true
    if (!message && !hasCommits) message = 'First version, saved with oneroof'
    if (!message && realChanges.length === 0) {
      message = 'Use the usual line endings (no code changes)'
      byOneroof = true
    }
    if (!message && untracked.length && realChanges.every((c) => untracked.includes(c.path))) {
      message = `Take ${untracked.join(', ')} out of GitHub (keys stay on this computer only)`
      byOneroof = true
    }
    if (!message) {
      report('Writing a note about what changed…')
      const written = await writeCommitMessage(dir, realChanges)
      message = written.message
      messageNote = written.why
      byOneroof = true
    }
    if (byOneroof) message = withCredit(message)
    if (untracked.length) {
      const warn = `${untracked.join(', ')} ${untracked.length === 1 ? 'was' : 'were'} on GitHub, so oneroof took ${untracked.length === 1 ? 'it' : 'them'} out (still on your computer). Keys in old commits stay readable: change them at their service.`
      messageNote = messageNote ? `${messageNote} ${warn}` : warn
    }
    report(`Saving ${filesChanged} file${filesChanged === 1 ? '' : 's'}…`)
    await git.commit({ fs: gitFs(dir), dir, message, author })
  } else if (!hasCommits) {
    throw new Error('This folder is empty, so there is nothing to push yet')
  }

  if (!originUrl) await git.addRemote({ fs: gitFs(dir), dir, remote: 'origin', url: repo.cloneUrl })

  const branch = (await git.currentBranch({ fs: gitFs(dir), dir })) || 'main'
  // Changes made on GitHub since the last save come in first
  if (originUrl) await bringInGithubChanges(dir, branch, token, author, report)
  report('Uploading to GitHub…')
  let lastPercent = -1
  const result = await git.push({
    fs: gitFs(dir),
    http,
    dir,
    remote: 'origin',
    ref: branch,
    onAuth: () => ({ username: 'x-access-token', password: token }),
    onProgress: ({ phase, loaded, total }) => {
      if (!total) return
      const percent = Math.floor((loaded / total) * 100)
      if (percent !== lastPercent) {
        lastPercent = percent
        report(`${phase} ${percent}%`)
      }
    }
  })
  if (!result.ok) throw new Error(result.error || 'GitHub rejected the upload')

  const commitSha = await git.resolveRef({ fs: gitFs(dir), dir, ref: branch })
  return {
    repoUrl: repo.htmlUrl,
    fullName: repo.fullName,
    filesChanged,
    branch,
    commitSha,
    message,
    messageNote
  }
}

// --- IPC ---

const inProgress = new Set<string>() // simple lock: one push per folder at a time

export function registerPushIpc(): void {
  ipcMain.handle('github:get-credit', () => creditOn())
  ipcMain.handle('github:set-credit', (_e, on: boolean) => {
    fs.writeFileSync(creditFile(), JSON.stringify({ credit: on === true }))
    return creditOn()
  })

  // "Write it for me": a suggested note for the changes now in the folder.
  // Reads only; nothing is staged or saved.
  ipcMain.handle('github:suggest-message', async (_e, folderPath: string) => {
    const dir = resolve(String(folderPath))
    if (!isPickedFolder(dir)) throw new Error('Please choose this folder again in the Code block')
    if (!fs.existsSync(join(dir, '.git')))
      return { message: 'First version, saved with oneroof', files: 0 }
    const changes = await listChanges(dir)
    if (changes.length === 0) return { message: '', files: 0 }
    const { message, by, why } = await writeCommitMessage(dir, changes)
    return { message, files: changes.length, by, why }
  })

  ipcMain.handle('github:push', async (event, req: PushRequest) => {
    const dir = resolve(req.folderPath)
    if (!isPickedFolder(dir)) {
      throw new Error('Please choose this folder again in the Code block')
    }
    if (inProgress.has(dir)) throw new Error('This folder is already being pushed')

    inProgress.add(dir)
    const report: Report = (message) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('github:push-progress', { nodeId: req.nodeId, message })
      }
    }
    try {
      return await pushToGithub(req, report)
    } finally {
      inProgress.delete(dir)
    }
  })
}
