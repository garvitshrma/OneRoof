import { bringBack, openInBrowser, whenBack } from './browser-sign-in'
import { app, BrowserWindow, ipcMain } from 'electron'
import { randomBytes } from 'crypto'
import { readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { serverCall, ServerSaid } from './oneroof-server'
import { isPickedFolder } from './folders'
import { diagnose, diagnoses, localKeyNames } from './deploy-rules'
import { announceAccounts, cachedAccount } from './accounts'

// Everything Vercel-related goes through this module (abstraction boundary).
//
// oneroof connects to Vercel as an integration ("oneroof" on Vercel). The
// person clicks Connect on Vercel's own page once; no CLI, no keys to copy.
// The integration's secret lives on the oneroof server (server/), which hands
// oneroof a fresh token for each hour of work. Tokens are kept in memory only.
// If "Sign in with Vercel" opens its API permissions later, only this file changes.

export type VercelUser = { username: string }

// The integration's address on Vercel (vercel.com/integrations/<slug>)
const VERCEL_SLUG = 'oneroof'

// Who is connected, remembered between starts so oneroof doesn't look signed
// out every time the internet blinks
const vercelUserFile = (): string => join(app.getPath('userData'), 'vercel-user.json')

function cachedUser(): VercelUser | null {
  try {
    return JSON.parse(readFileSync(vercelUserFile(), 'utf8')) as VercelUser
  } catch {
    return null
  }
}

function forgetVercel(): void {
  rmSync(vercelUserFile(), { force: true })
  token = null
}

// --- Tokens: one hour each, from the oneroof server, kept in memory ---

type Token = { token: string; teamId: string | null; until: number }
let token: Token | null = null

async function vercelToken(): Promise<Token> {
  if (token && token.until > Date.now() + 2 * 60_000) return token
  try {
    const t = await serverCall<{ token: string; expiresIn: number; teamId: string | null }>(
      '/v1/vercel/token'
    )
    token = { token: t.token, teamId: t.teamId, until: Date.now() + t.expiresIn * 1000 }
    return token
  } catch (err) {
    if (err instanceof ServerSaid && err.code === 'vercel-not-connected') forgetVercel()
    throw err
  }
}

// --- Vercel REST API ---

class VercelApiError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number
  ) {
    super(message)
  }
}

export async function vercelApi<T>(
  endpoint: string,
  options: { method?: string; body?: unknown; query?: Record<string, string> } = {},
  retried = false
): Promise<T> {
  const t = await vercelToken()
  const url = new URL(`https://api.vercel.com${endpoint}`)
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value)
  // Installed on a team: every request names the team
  if (t.teamId && !url.searchParams.has('teamId')) url.searchParams.set('teamId', t.teamId)

  const res = await fetch(url, {
    method: options.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${t.token}`,
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(60_000)
  })
  const text = await res.text()
  let json: unknown = null
  try {
    json = JSON.parse(text || 'null')
  } catch {
    // not JSON
  }
  if (!res.ok) {
    const error = (json as { error?: { code?: string; message?: string } } | null)?.error
    // The hour ran out early, or the token was replaced: get a fresh one once
    if (res.status === 401 && !retried) {
      token = null
      return vercelApi<T>(endpoint, options, true)
    }
    console.error(`[vercel api] ${options.method ?? 'GET'} ${endpoint} failed (${res.status})`)
    throw new VercelApiError(
      error?.message ?? `Vercel answered ${res.status}`,
      error?.code ?? 'unknown',
      res.status
    )
  }
  return json as T
}

// Who is connected. null when oneroof isn't connected to Vercel; a network
// hiccup keeps the last known account.
async function whoami(): Promise<VercelUser | null> {
  const known = cachedUser()
  if (!known) return null
  try {
    const { user } = await vercelApi<{ user: { username: string } }>('/v2/user')
    const me = { username: user.username }
    try {
      writeFileSync(vercelUserFile(), JSON.stringify(me))
    } catch {
      /* only a cache */
    }
    return me
  } catch (err) {
    if (err instanceof ServerSaid && /not-connected|signed-out/.test(err.code)) return null
    return known
  }
}

// --- Connecting (one at a time) ---

type ConnectSession = {
  state: string // random; proves the connection on Vercel is the one this oneroof started
  appWindow: BrowserWindow | null // oneroof's window, brought back after Connect
  cancelled: boolean
}

let pending: ConnectSession | null = null

// --- Environment variables ---

export type VercelEnvInput = {
  key: string
  value: string
  type: 'sensitive' | 'encrypted'
  visibility: 'secret' | 'config'
  target: Array<'production' | 'preview' | 'development'>
}
type ListedEnv = { id: string; key: string }

// Sets a variable on a project. An existing one is updated in place; a new one
// is created. (Vercel's "upsert" refuses to replace a variable that an
// integration didn't create, so oneroof doesn't rely on it.)
export async function putVercelEnv(
  projectId: string,
  env: VercelEnvInput,
  known?: ListedEnv[]
): Promise<void> {
  const id = encodeURIComponent(projectId)
  const list = async (): Promise<ListedEnv[]> =>
    (await vercelApi<{ envs?: ListedEnv[] }>(`/v10/projects/${id}/env`)).envs ?? []
  const update = async (existing: ListedEnv[]): Promise<void> => {
    for (const e of existing) {
      await vercelApi(`/v9/projects/${id}/env/${encodeURIComponent(e.id)}`, {
        method: 'PATCH',
        body: { value: env.value, target: env.target }
      })
    }
  }

  const existing = (known ?? (await list())).filter((e) => e.key === env.key)
  if (existing.length) return update(existing)
  try {
    await vercelApi(`/v10/projects/${id}/env`, { method: 'POST', body: env })
  } catch (err) {
    // Created meanwhile (or missing from the list we had): update it instead
    if (!/already exists/i.test((err as Error).message)) throw err
    await update((await list()).filter((e) => e.key === env.key))
  }
}

type Project = {
  id: string
  name: string
  createdAt?: number
  link?: { type?: string; org?: string; repo?: string; productionBranch?: string }
  targets?: { production?: { alias?: string[] } }
  rootDirectory?: string | null
}

type Deployment = {
  id: string
  url: string
  readyState: 'QUEUED' | 'INITIALIZING' | 'BUILDING' | 'READY' | 'ERROR' | 'CANCELED'
  alias?: string[]
  aliasAssigned?: boolean | number | null
  errorMessage?: string
}

export type DeployRequest = {
  nodeId: string
  projectName: string
  repoFullName: string
  // Optional: deploy this exact commit (used when oneroof fills in for a missed auto-deploy)
  branch?: string
  commitSha?: string
  // The project on this computer, so the deploy doctor can look at its files
  folder?: string
  // The website's folder inside the repo, when it isn't at the top (like "frontend")
  rootDirectory?: string
}
export type DeployResult = { projectId: string; projectName: string; url: string }
type DeployReport = (update: { message: string; logs?: string[] }) => void

const PROJECT_NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/

const isMissingGithubAccess = (err: unknown): boolean =>
  err instanceof VercelApiError &&
  /install|integration|repo_not_found|not found|access|permission/i.test(
    `${err.code} ${err.message}`
  ) &&
  /git/i.test(`${err.code} ${err.message}`)

const sameRepo = (project: Project, owner: string, repo: string): boolean =>
  project.link?.type === 'github' &&
  project.link.org?.toLowerCase() === owner.toLowerCase() &&
  project.link.repo?.toLowerCase() === repo.toLowerCase()

// Projects already deploying this repo, oldest first (the original one wins)
async function projectsForRepo(owner: string, repo: string): Promise<Project[]> {
  const res = await vercelApi<{ projects?: Project[] }>('/v10/projects', {
    query: { repoUrl: `https://github.com/${owner}/${repo}`, limit: '20' }
  })
  return (res.projects ?? [])
    .filter((p) => sameRepo(p, owner, repo))
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
}

// The project a repo already has, if any, with the address it's served at
export async function findProjectForRepo(
  repoFullName: string
): Promise<{ id: string; name: string; url: string } | null> {
  const [owner, repo] = repoFullName.split('/')
  if (!owner || !repo) return null
  const found = (await projectsForRepo(owner, repo))[0]
  if (!found) return null
  const alias = found.targets?.production?.alias?.[0]
  return { id: found.id, name: found.name, url: `https://${alias ?? `${found.name}.vercel.app`}` }
}

// Step 1: find or create the project, linked to the GitHub repo (safe to retry).
// A repo that already has a project keeps it, whatever the block's name says:
// same project, same address.
async function ensureProject(name: string, owner: string, repo: string): Promise<Project> {
  const forRepo = await projectsForRepo(owner, repo).catch(() => [])
  if (forRepo[0]) return forRepo[0]

  let existing: Project | null = null
  try {
    existing = await vercelApi<Project>(`/v9/projects/${encodeURIComponent(name)}`)
  } catch (err) {
    if (
      !(err instanceof VercelApiError) ||
      !/not.?found|404/i.test(`${err.code} ${err.message} ${err.status}`)
    ) {
      throw err
    }
  }

  if (existing) {
    if (sameRepo(existing, owner, repo)) return existing // retry: reuse it
    if (existing.link?.repo) {
      throw new Error(
        `You already have a Vercel project called "${name}" linked to another repo. Pick a different name.`
      )
    }
    await vercelApi(`/v9/projects/${existing.id}/link`, {
      method: 'POST',
      body: { type: 'github', repo: `${owner}/${repo}` }
    })
    return vercelApi<Project>(`/v9/projects/${existing.id}`)
  }

  return vercelApi<Project>('/v11/projects', {
    method: 'POST',
    body: { name, gitRepository: { type: 'github', repo: `${owner}/${repo}` } }
  })
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const STATE_LABEL: Record<Deployment['readyState'], string> = {
  QUEUED: 'Waiting in line…',
  INITIALIZING: 'Getting ready…',
  BUILDING: 'Building your site…',
  READY: 'Going live…',
  ERROR: 'Build failed',
  CANCELED: 'Deploy was cancelled'
}

// The last few build log lines, so the block can show what's happening
async function latestLogs(deploymentId: string, count = 6): Promise<string[]> {
  try {
    const events = await vercelApi<
      Array<{ type?: string; payload?: { text?: string }; text?: string }>
    >(`/v3/deployments/${deploymentId}/events`, { query: { builds: '1' } })
    return (Array.isArray(events) ? events : [])
      .filter((e) => e.type === 'stdout' || e.type === 'stderr' || e.type === 'command')
      .map((e) => (e.payload?.text ?? e.text ?? '').trim())
      .filter(Boolean)
      .slice(-count)
  } catch {
    return []
  }
}

// Prefer the short production address (my-app.vercel.app) over the long unique one
function bestUrl(deployment: Deployment): string {
  const aliases = (deployment.alias ?? []).filter((a) => a.endsWith('.vercel.app'))
  aliases.sort((a, b) => a.length - b.length)
  return `https://${aliases[0] ?? deployment.url}`
}

// --- Which deployment is live, rollbacks, and bringing the newest back ---

async function servingId(projectId: string): Promise<string | null> {
  const p = await vercelApi<{ targets?: { production?: { id?: string } } }>(
    `/v9/projects/${encodeURIComponent(projectId)}`
  )
  return p.targets?.production?.id ?? null
}

async function readyProduction(projectId: string): Promise<ListedDeployment[]> {
  const { deployments } = await vercelApi<{ deployments: ListedDeployment[] }>('/v6/deployments', {
    query: { projectId, limit: '10', target: 'production', state: 'READY' }
  })
  return [...(deployments ?? [])].sort((a, b) => b.created - a.created)
}

// After a rollback Vercel stops making new deploys live by itself; promoting
// one makes it live and turns that back on
async function promote(projectId: string, deploymentId: string): Promise<void> {
  await vercelApi(
    `/v10/projects/${encodeURIComponent(projectId)}/promote/${encodeURIComponent(deploymentId)}`,
    { method: 'POST', body: {} }
  )
}

// Put the version before the live one back online. (On the free plan Vercel
// only goes back one step.)
export async function rollback(
  projectId: string
): Promise<{ createdAt: number; commitMessage?: string }> {
  const [current, ready] = await Promise.all([servingId(projectId), readyProduction(projectId)])
  const live = ready.find((d) => d.uid === current) ?? ready[0]
  const prev = live ? ready.find((d) => d.created < live.created) : undefined
  if (!prev) throw new Error('There is no earlier working version of this website to go back to')
  await vercelApi(
    `/v1/projects/${encodeURIComponent(projectId)}/rollback/${encodeURIComponent(prev.uid)}`,
    { method: 'POST', body: {} }
  )
  return { createdAt: prev.created, commitMessage: prev.meta?.githubCommitMessage?.split('\n')[0] }
}

// Is an older version live while a newer working one exists? (after a rollback)
async function isBehind(projectId: string): Promise<boolean> {
  const [current, ready] = await Promise.all([servingId(projectId), readyProduction(projectId)])
  return !!current && !!ready[0] && ready[0].uid !== current
}

async function deploy(req: DeployRequest, report: DeployReport): Promise<DeployResult> {
  const [owner, repo] = req.repoFullName.split('/')
  if (!owner || !repo) throw new Error('Push this project to GitHub first')
  const name = req.projectName.trim().toLowerCase()
  if (!PROJECT_NAME.test(name)) {
    throw new Error(
      'Project names can use lowercase letters, numbers, dots, dashes and underscores'
    )
  }

  report({ message: 'Setting up the Vercel project…' })
  const project = await ensureProject(name, owner, repo)
  // The website lives in a folder of the repo: Vercel builds from there
  const root = (req.rootDirectory ?? '').replace(/^\.?\/+|\/+$/g, '')
  if (root && !/(^|\/)\.\.(\/|$)/.test(root) && (project.rootDirectory ?? '') !== root) {
    await vercelApi(`/v9/projects/${encodeURIComponent(project.id)}`, {
      method: 'PATCH',
      body: { rootDirectory: root }
    })
  }

  report({ message: 'Starting the deploy…' })
  const created = await vercelApi<Deployment>('/v13/deployments', {
    method: 'POST',
    query: { skipAutoDetectionConfirmation: '1' }, // let Vercel detect the framework itself
    body: {
      name: project.name,
      project: project.id,
      target: 'production',
      gitSource: {
        type: 'github',
        org: owner,
        repo,
        ref: req.branch ?? project.link?.productionBranch ?? 'main',
        ...(req.commitSha ? { sha: req.commitSha } : {})
      }
    }
  })

  // Watch the build by polling (a server-less app can't receive webhooks)
  const deadline = Date.now() + 15 * 60 * 1000
  let lastState = ''
  let readySince = 0
  while (Date.now() < deadline) {
    await sleep(3000)
    const d = await vercelApi<Deployment>(`/v13/deployments/${created.id}`)
    const logs =
      d.readyState === 'BUILDING' || d.readyState === 'ERROR' ? await latestLogs(d.id) : []

    if (d.readyState === 'ERROR' || d.readyState === 'CANCELED') {
      const detail = logs.length ? `\n${logs.slice(-3).join('\n')}` : ''
      const raw = `${d.errorMessage || STATE_LABEL[d.readyState]}${detail}`
      if (d.readyState === 'ERROR') {
        // The deploy doctor: what went wrong, in plain words, and a fix
        const base = req.folder && isPickedFolder(req.folder) ? req.folder : undefined
        const folder = base && root ? join(base, root) : base
        const full = await latestLogs(d.id, 300)
        const diagnosis = diagnose({
          log: full.join('\n'),
          error: d.errorMessage ?? '',
          folder,
          localKeys: localKeyNames(folder)
        })
        if (diagnosis) {
          diagnoses.set(req.nodeId, { diagnosis, projectId: project.id, folder })
          throw new Error(`${diagnosis.title}. ${diagnosis.explain}`)
        }
      }
      throw new Error(raw)
    }
    if (d.readyState === 'READY' && d.aliasAssigned) {
      return { projectId: project.id, projectName: project.name, url: bestUrl(d) }
    }
    if (d.readyState === 'READY') {
      readySince ||= Date.now()
      // Built but not made live: usually because of an earlier rollback.
      // Your newest save should be what's online, so make it live.
      if (Date.now() - readySince > 8000) {
        try {
          if ((await servingId(project.id)) !== d.id) await promote(project.id, d.id)
        } catch {
          // couldn't promote; the site still works on its deployment URL
        }
        return { projectId: project.id, projectName: project.name, url: bestUrl(d) }
      }
    }
    if (d.readyState !== lastState || logs.length) {
      lastState = d.readyState
      report({ message: STATE_LABEL[d.readyState], logs })
    }
  }
  throw new Error('The deploy is taking unusually long. Check it on vercel.com.')
}

// --- Watching the latest deploy (pushes to GitHub deploy automatically) ---

type ListedDeployment = {
  uid: string
  state?: Deployment['readyState']
  readyState?: Deployment['readyState']
  created: number
  meta?: { githubCommitMessage?: string; githubCommitSha?: string }
}

export type LatestDeployment = {
  id: string
  state: Deployment['readyState']
  createdAt: number
  commitMessage?: string
  commitSha?: string
  logs: string[]
}

export async function latestDeployment(projectId: string): Promise<LatestDeployment | null> {
  const { deployments } = await vercelApi<{ deployments: ListedDeployment[] }>('/v6/deployments', {
    query: { projectId, limit: '1', target: 'production' }
  })
  const d = deployments?.[0]
  if (!d) return null

  // Normalise the state: list responses can use `state` or `readyState`, in any case
  const raw = String(d.readyState ?? d.state ?? 'QUEUED').toUpperCase()
  const state = (raw === 'BUILT' ? 'READY' : raw) as Deployment['readyState']
  const busy = state === 'QUEUED' || state === 'INITIALIZING' || state === 'BUILDING'
  return {
    id: d.uid,
    state,
    createdAt: d.created,
    commitMessage: d.meta?.githubCommitMessage?.split('\n')[0],
    commitSha: d.meta?.githubCommitSha ?? (d as { gitSource?: { sha?: string } }).gitSource?.sha,
    logs: busy || state === 'ERROR' ? await latestLogs(d.uid) : []
  }
}

export function registerVercelIpc(): void {
  ipcMain.handle('vercel:get-user', () => cachedAccount('vercel', whoami))

  // Step 1: open Vercel's Connect page for the oneroof integration
  ipcMain.handle('vercel:start-sign-in', async (event) => {
    if (pending) pending.cancelled = true
    const session: ConnectSession = {
      state: randomBytes(32).toString('base64url'),
      appWindow: BrowserWindow.fromWebContents(event.sender),
      cancelled: false
    }
    pending = session
    await openInBrowser(
      `https://vercel.com/integrations/${VERCEL_SLUG}/new?state=${encodeURIComponent(session.state)}`
    )
    return { ok: true }
  })

  // Step 2: wait until the person has pressed Connect, then read who they are
  ipcMain.handle('vercel:finish-sign-in', async () => {
    const session = pending
    if (!session) throw new Error('No sign-in in progress')
    const giveUpAt = Date.now() + 15 * 60_000
    try {
      for (;;) {
        if (session.cancelled) throw new Error('Sign-in cancelled')
        try {
          await serverCall('/v1/vercel/claim', { state: session.state })
          break
        } catch (err) {
          // "not-yet" just means they haven't pressed Connect: keep waiting
          if (!(err instanceof ServerSaid && err.code === 'not-yet')) throw err
        }
        if (Date.now() > giveUpAt) throw new Error('Vercel sign-in timed out. Try again.')
        await sleep(2000)
      }
      token = null
      writeFileSync(vercelUserFile(), JSON.stringify({ username: '' }))
      bringBack(session.appWindow)
      const user = await whoami()
      announceAccounts('vercel')
      return user
    } finally {
      if (pending === session) pending = null
    }
  })

  ipcMain.handle('vercel:cancel-sign-in', () => {
    if (pending) pending.cancelled = true
  })

  // Signing out also removes oneroof from the person's Vercel account
  ipcMain.handle('vercel:sign-out', async () => {
    await serverCall('/v1/vercel/disconnect').catch(() => null)
    forgetVercel()
    announceAccounts('vercel')
  })

  ipcMain.handle('vercel:latest-deployment', (_event, projectId: string) =>
    latestDeployment(projectId)
  )

  const deploying = new Set<string>() // simple lock: one deploy per repo at a time

  ipcMain.handle('vercel:find-for-repo', (_e, repoFullName: string) =>
    findProjectForRepo(String(repoFullName)).catch(() => null)
  )
  ipcMain.handle('vercel:rollback', (_e, projectId: string) => rollback(String(projectId)))
  ipcMain.handle('vercel:is-behind', (_e, projectId: string) =>
    isBehind(String(projectId)).catch(() => false)
  )
  ipcMain.handle('vercel:deploy', async (event, req: DeployRequest) => {
    if (deploying.has(req.repoFullName)) throw new Error('This project is already deploying')
    deploying.add(req.repoFullName)
    diagnoses.delete(req.nodeId) // a new try: the old diagnosis no longer applies
    const report: DeployReport = (update) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('vercel:deploy-progress', { nodeId: req.nodeId, ...update })
      }
    }
    try {
      return await deploy(req, report)
    } catch (err) {
      if (isMissingGithubAccess(err)) throw new Error('NEEDS_GITHUB_ACCESS', { cause: err })
      throw err
    } finally {
      deploying.delete(req.repoFullName)
    }
  })

  // One-time step: let Vercel's GitHub app see the user's repos. Opens in the
  // user's browser (signed in to GitHub already); resolves when they come back.
  ipcMain.handle('vercel:open-github-access', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    await openInBrowser('https://github.com/apps/vercel/installations/new')
    await whenBack(win)
  })
}
