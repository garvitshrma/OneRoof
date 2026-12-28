import { app, BrowserWindow, ipcMain } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { existsSync, mkdirSync } from 'fs'
import { join } from 'path'

// Everything Vercel-related goes through this module (abstraction boundary).
// Today it drives the official Vercel CLI; if "Sign in with Vercel" API access
// opens up later, only this file needs to change.

export type VercelUser = { username: string }

// oneroof's own private CLI config, so it never touches the user's terminal login
function configDir(): string {
  const dir = join(app.getPath('userData'), 'vercel-cli')
  mkdirSync(dir, { recursive: true })
  return dir
}

// Find the CLI: the native binary if it's there, otherwise the JS launcher run
// with Electron's built-in Node (so users never need to install Node or the CLI)
function resolveCli(): { command: string; prefix: string[]; env: Record<string, string> } {
  const exe = process.platform === 'win32' ? 'vercel.exe' : 'vercel'
  const pkg = `vc-native-${process.platform}-${process.arch}`
  // In the installed app the code is packed in app.asar, and programs that
  // must run sit beside it in app.asar.unpacked. Electron reports a file
  // inside app.asar as existing even when it's really in the unpacked folder,
  // but Windows can't run anything from inside the archive. So look in the
  // unpacked folder first, and never hand Windows a path inside app.asar.
  const appPath = app.getAppPath()
  const roots = appPath.endsWith('app.asar')
    ? [appPath.replace(/app\.asar$/, 'app.asar.unpacked')]
    : [appPath] // development: plain folders
  for (const root of roots) {
    const bin = join(root, 'node_modules', '@vercel', pkg, 'bin', exe)
    if (existsSync(bin)) return { command: bin, prefix: [], env: {} }
  }
  return {
    command: process.execPath,
    prefix: [join(app.getAppPath(), 'node_modules', 'vercel', 'dist', 'vc.js')],
    env: { ELECTRON_RUN_AS_NODE: '1' }
  }
}

// Strip terminal colour codes so we can read the output as plain text
/* eslint-disable no-control-regex */
const stripAnsi = (text: string): string =>
  text.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '')

/* eslint-enable no-control-regex */

type RunResult = { code: number; output: string; stdout: string }

function runVercel(
  args: string[],
  options: { cwd?: string; input?: string; onOutput?: (text: string) => void } = {}
): { child: ChildProcess; done: Promise<RunResult> } {
  const cli = resolveCli()
  const child = spawn(cli.command, [...cli.prefix, ...args, '--global-config', configDir()], {
    cwd: options.cwd ?? configDir(),
    windowsHide: true,
    env: {
      ...process.env,
      ...cli.env,
      CI: '1', // don't let the CLI open the system browser; oneroof shows its own window
      NO_COLOR: '1',
      FORCE_COLOR: '0',
      VERCEL_TELEMETRY_DISABLED: '1'
    }
  })
  let output = ''
  let stdout = ''
  const collect = (chunk: Buffer, isStdout: boolean): void => {
    const text = stripAnsi(chunk.toString())
    output += text
    if (isStdout) stdout += text
    options.onOutput?.(text)
  }
  child.stdout?.on('data', (chunk: Buffer) => collect(chunk, true))
  child.stderr?.on('data', (chunk: Buffer) => collect(chunk, false))
  if (options.input !== undefined) {
    child.stdin?.write(options.input)
    child.stdin?.end()
  }
  const done = new Promise<RunResult>((resolve) => {
    child.on('error', (err) => resolve({ code: -1, output: output + String(err), stdout }))
    child.on('close', (code) => resolve({ code: code ?? -1, output, stdout }))
  })
  return { child, done }
}

/** The last meaningful line of CLI output, for friendly error messages */
const lastLine = (output: string): string =>
  output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^[-\\|/⠁-⣿]$/.test(l))
    .pop() ?? 'Vercel CLI failed'

async function whoami(): Promise<VercelUser | null> {
  const { done } = runVercel(['whoami'])
  const { code, output } = await done
  if (code !== 0) return null
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const username = lines.pop()
  return username ? { username } : null
}

// --- Sign-in session (one at a time) ---

type LoginSession = {
  child: ChildProcess
  done: Promise<RunResult>
  window: BrowserWindow | null
  cancelled: boolean
}

let pending: LoginSession | null = null

function closeLoginWindow(): void {
  if (pending?.window && !pending.window.isDestroyed()) pending.window.close()
}

// --- Vercel REST API, called through the CLI's `vercel api` (it handles login + refresh) ---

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
  options: { method?: string; body?: unknown; query?: Record<string, string> } = {}
): Promise<T> {
  const args = ['api', endpoint, '--raw', '-X', options.method ?? 'GET']
  for (const [key, value] of Object.entries(options.query ?? {})) args.push('-q', `${key}=${value}`)
  if (options.body !== undefined) args.push('--input', '-')
  // the CLI asks for confirmation on DELETE; OneRoof's UI already asked the user
  if (options.method === 'DELETE') args.push('--dangerously-skip-permissions')
  const { done } = runVercel(args, {
    input: options.body !== undefined ? JSON.stringify(options.body) : undefined
  })
  const { code, stdout, output } = await done

  let json: unknown = null
  try {
    json = JSON.parse(stdout.trim() || 'null')
  } catch {
    // not JSON (e.g. a plain-text CLI error)
  }
  const error = (json as { error?: { code?: string; message?: string } } | null)?.error
  if (code !== 0 || error) {
    console.error(
      `[vercel api] ${options.method ?? 'GET'} ${endpoint} failed (exit ${code}):\n${output.trim()}`
    )
    const status = Number(output.match(/\b(4\d\d|5\d\d)\b/)?.[1] ?? 0)
    throw new VercelApiError(error?.message ?? lastLine(output), error?.code ?? 'unknown', status)
  }
  return json as T
}

type Project = {
  id: string
  name: string
  createdAt?: number
  link?: { type?: string; org?: string; repo?: string; productionBranch?: string }
  targets?: { production?: { alias?: string[] } }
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
async function latestLogs(deploymentId: string): Promise<string[]> {
  try {
    const events = await vercelApi<
      Array<{ type?: string; payload?: { text?: string }; text?: string }>
    >(`/v3/deployments/${deploymentId}/events`, { query: { builds: '1' } })
    return (Array.isArray(events) ? events : [])
      .filter((e) => e.type === 'stdout' || e.type === 'stderr' || e.type === 'command')
      .map((e) => (e.payload?.text ?? e.text ?? '').trim())
      .filter(Boolean)
      .slice(-6)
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
      throw new Error(`${d.errorMessage || STATE_LABEL[d.readyState]}${detail}`)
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
  ipcMain.handle('vercel:get-user', () => whoami())

  // Step 1: start `vercel login`, catch its approval link, show it in an in-app window
  ipcMain.handle('vercel:start-sign-in', async (event) => {
    if (pending) {
      pending.cancelled = true
      pending.child.kill()
      closeLoginWindow()
      pending = null
    }

    let resolveUrl: (url: string) => void = () => {}
    const urlFound = new Promise<string>((resolve) => (resolveUrl = resolve))
    let seen = ''
    const run = runVercel(['login'], {
      onOutput: (text) => {
        seen += text
        const match = seen.match(/https:\/\/vercel\.com\/\S*(?:device|oauth)\S*/)
        if (match) resolveUrl(match[0])
      }
    })

    const url = await Promise.race([
      urlFound,
      run.done.then(({ output }) => {
        throw new Error(lastLine(output))
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Vercel took too long to respond')), 30000)
      )
    ])

    const parent = BrowserWindow.fromWebContents(event.sender) ?? undefined
    const window = new BrowserWindow({
      width: 520,
      height: 760,
      parent,
      title: 'Sign in to Vercel',
      autoHideMenuBar: true,
      webPreferences: { partition: 'persist:vercel' }
    })
    window.loadURL(url)

    const session: LoginSession = {
      child: run.child,
      done: run.done,
      window,
      cancelled: false
    }
    pending = session
    window.on('closed', () => {
      session.window = null
      // Closing the window before approving means "cancel"
      if (pending === session && session.child.exitCode === null) {
        session.cancelled = true
        session.child.kill()
      }
    })
    return { ok: true }
  })

  // Step 2: wait for the CLI to finish logging in, then read who we are
  ipcMain.handle('vercel:finish-sign-in', async () => {
    const session = pending
    if (!session) throw new Error('No sign-in in progress')
    try {
      const { code, output } = await session.done
      if (session.cancelled) throw new Error('Sign-in cancelled')
      if (code !== 0) throw new Error(lastLine(output))
      return await whoami()
    } finally {
      closeLoginWindow()
      if (pending === session) pending = null
    }
  })

  ipcMain.handle('vercel:cancel-sign-in', () => {
    if (!pending) return
    pending.cancelled = true
    pending.child.kill()
    closeLoginWindow()
  })

  ipcMain.handle('vercel:sign-out', async () => {
    await runVercel(['logout']).done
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

  // One-time step: let Vercel's GitHub app see the user's repos.
  // Uses the same window session as GitHub sign-in, so they're usually already logged in.
  ipcMain.handle('vercel:open-github-access', (event) => {
    const parent = BrowserWindow.fromWebContents(event.sender) ?? undefined
    const window = new BrowserWindow({
      width: 900,
      height: 800,
      parent,
      title: 'Give Vercel access to GitHub',
      autoHideMenuBar: true,
      webPreferences: { partition: 'persist:github' }
    })
    window.loadURL('https://github.com/apps/vercel/installations/new')
    return new Promise<void>((resolve) => window.on('closed', () => resolve()))
  })
}
