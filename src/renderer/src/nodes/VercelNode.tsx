import { useEffect, useState } from 'react'
import {
  Handle,
  Position,
  useNodeConnections,
  useNodesData,
  useReactFlow,
  type Node,
  type NodeProps
} from '@xyflow/react'
import { DeployIcon } from './icons'
import Fold from './Fold'
import DeployDoctor from './DeployDoctor'
import * as cmd from '../commands'
import { setRun, useNote, useRun, useRuns } from '../stores/runs'
import { recall, remember } from '../stores/remember'

type VercelNodeData = {
  projectName?: string
  projectId?: string
  url?: string
  // Wiring to a Render backend
  backendChoice?: 'auto' | 'env' | 'proxy'
  wiredMode?: 'env' | 'proxy'
  wiredChoice?: 'auto' | 'env' | 'proxy' // the option that was selected when it was connected
  wiredUrl?: string
  wiredKey?: string | null
}
type BackendData = { url?: string | null; serviceName?: string }

const CHOICES: Array<{ id: 'auto' | 'env' | 'proxy'; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'env', label: 'Env var' },
  { id: 'proxy', label: '/api proxy' }
]
type VercelNodeType = Node<VercelNodeData, 'vercel'>
type GithubNodeData = { repoName?: string; repoFullName?: string }

// Live status (not saved in the canvas)
type AuthState =
  | { status: 'loading' }
  | { status: 'signed-out'; error?: string }
  | { status: 'starting' }
  | { status: 'waiting' }
  | { status: 'signed-in'; username: string }

type LatestDeployment = Awaited<ReturnType<typeof window.oneroof.vercel.latestDeployment>>

const BUSY_STATES = ['QUEUED', 'INITIALIZING', 'BUILDING']

// "3 min ago"
function timeAgo(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}

const cleanError = cmd.cleanError

// "My-App" -> "my-app" (Vercel project names are lowercase)
const toProjectName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')

export default function VercelNode({ id, data }: NodeProps<VercelNodeType>): React.JSX.Element {
  const { updateNodeData, updateEdge } = useReactFlow()
  const [auth, setAuth] = useState<AuthState>(
    () => recall<AuthState>('auth:vercel') ?? { status: 'loading' }
  )
  // Deploy progress, notes and "watch closely" come from the shared runs store
  const run = useRun(id)
  const autoNote = useNote(id)
  const fastUntil = useRuns((s) => s.fastUntil[id] ?? 0)
  const deploying = run?.status === 'running'

  // The last deploy seen for this project shows at once when the canvas reopens
  const [latest, setLatest] = useState<LatestDeployment>(() =>
    data.projectId ? (recall<LatestDeployment>(`vercel:${data.projectId}`) ?? null) : null
  )
  const [watchError, setWatchError] = useState<string | null>(null)

  // Which GitHub block feeds this one?
  // Several blocks can plug in (GitHub, Secrets): find the GitHub one
  const connections = useNodeConnections({ handleType: 'target' })
  const sources = useNodesData<Node<GithubNodeData>>(connections.map((c) => c.source))
  const source = sources.find((n) => n.type === 'github') ?? sources[0]
  const connection = connections.find((c) => c.source === source?.id)
  const github = connection && source?.type === 'github' ? source.data : undefined
  // A Render block plugged in = this website's backend
  const backend = sources.find((n) => n.type === 'render')?.data as BackendData | undefined

  // Signed in? On first render, and whenever someone signs in or out anywhere
  useEffect(() => {
    const load = (): void => {
      window.oneroof.vercel
        .getUser()
        .then((user) =>
          setAuth(
            remember<AuthState>(
              'auth:vercel',
              user ? { status: 'signed-in', username: user.username } : { status: 'signed-out' }
            )
          )
        )
        .catch(() => setAuth({ status: 'signed-out' }))
    }
    load()
    return window.oneroof.accounts.onChanged((s) => s === 'vercel' && load())
  }, [])

  // Auto-fill the project name from the repo name
  useEffect(() => {
    const repo = github?.repoFullName?.split('/')[1] ?? github?.repoName
    if (repo && !data.projectName) updateNodeData(id, { projectName: toProjectName(repo) })
  }, [github?.repoFullName, github?.repoName, data.projectName, id, updateNodeData])

  // Watch the latest deploy. Adaptive polling: every 3s while something is
  // building or just after a push, every 15s otherwise, and never while the
  // window is hidden (saves API calls and respects Vercel's rate limits).
  useEffect(() => {
    if (auth.status !== 'signed-in' || !data.projectId || deploying) return
    const projectId = data.projectId
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async (): Promise<void> => {
      let busy = false
      if (document.visibilityState === 'visible') {
        try {
          const d = await window.oneroof.vercel.latestDeployment(projectId)
          if (cancelled) return
          setLatest(remember(`vercel:${projectId}`, d))
          setWatchError(d ? null : 'No deploys found for this project yet')
          busy = !!d && BUSY_STATES.includes(d.state)
        } catch (err) {
          setWatchError(cleanError(err, 'Could not check the latest deploy'))
        }
      }
      if (cancelled) return
      const fast = busy || Date.now() < fastUntil
      timer = setTimeout(tick, fast ? 3000 : 15000)
    }
    tick()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [auth.status, data.projectId, deploying, fastUntil])

  // The connection line mirrors the site's health: green = live, red = broken
  useEffect(() => {
    if (!connection?.edgeId || !latest) return
    if (latest.state === 'READY') updateEdge(connection.edgeId, { className: 'edge--live' })
    if (latest.state === 'ERROR') updateEdge(connection.edgeId, { className: 'edge--error' })
  }, [latest?.state, connection?.edgeId, updateEdge, latest])

  async function signIn(): Promise<void> {
    try {
      setAuth({ status: 'starting' })
      await window.oneroof.vercel.startSignIn()
      setAuth({ status: 'waiting' })
      const user = await window.oneroof.vercel.finishSignIn()
      setAuth(
        user
          ? { status: 'signed-in', username: user.username }
          : { status: 'signed-out', error: 'Signed in, but could not read your Vercel account' }
      )
    } catch (err) {
      setAuth({ status: 'signed-out', error: cleanError(err, 'Sign-in failed') })
    }
  }

  async function signOut(): Promise<void> {
    await window.oneroof.vercel.signOut()
    setAuth({ status: 'signed-out' })
  }

  function startDeploy(): void {
    cmd.run('vercel.deploy', { blockId: id }).catch(() => {})
  }

  async function giveAccess(): Promise<void> {
    await window.oneroof.vercel.openGithubAccess()
    setRun(id, undefined) // they came back from the browser: let them try again
  }

  // What's still missing before we can deploy? (null = ready)
  const missing = !connection
    ? 'Connect a GitHub block to deploy'
    : source?.type !== 'github'
      ? 'Vercel deploys from GitHub. Connect a GitHub block here.'
      : !github?.repoFullName
        ? 'Save your code to GitHub first'
        : !data.projectName
          ? 'Add a project name'
          : null

  // Set up once (put online): the block shows how it's doing and its button,
  // and the rest is folded under Settings
  const set = !!data.projectId
  const backendOk =
    !!backend?.url &&
    data.wiredUrl === backend.url &&
    (data.wiredChoice ?? data.wiredMode) === (data.backendChoice ?? 'auto')
  const projectField = (
    <label className="field">
      <span className="field-label">Project name</span>
      <input
        className="nodrag"
        placeholder="my-app"
        value={data.projectName ?? ''}
        onChange={(e) => updateNodeData(id, { projectName: e.target.value })}
      />
    </label>
  )
  const backendWire = backend ? (
    <div className="backend-wire">
      <div className="field-label">
        Backend{backend.serviceName ? `: ${backend.serviceName}` : ''}
      </div>
      {!backend.url ? (
        <p className="hint hint--todo">Set up the Render backend first</p>
      ) : (
        <>
          <div
            className="segmented segmented--small nodrag"
            role="radiogroup"
            aria-label="How to connect"
          >
            {CHOICES.map((c) => (
              <button
                key={c.id}
                role="radio"
                aria-checked={(data.backendChoice ?? 'auto') === c.id}
                className={(data.backendChoice ?? 'auto') === c.id ? 'is-active' : ''}
                onClick={() => updateNodeData(id, { backendChoice: c.id })}
              >
                {c.label}
              </button>
            ))}
          </div>
          <p className="hint">
            {(data.backendChoice ?? 'auto') === 'env'
              ? 'Sets an API URL variable (like VITE_API_URL) and redeploys. For sites with a build step.'
              : (data.backendChoice ?? 'auto') === 'proxy'
                ? 'Forwards /api/* on your site to the backend. Works for any site, no CORS needed.'
                : 'Picks an env var for Vite, Next and similar, or the /api proxy for plain sites.'}
          </p>
          {data.wiredUrl === backend.url &&
          (data.wiredChoice ?? data.wiredMode) === (data.backendChoice ?? 'auto') ? (
            <div className="status status--ok">
              Connected
              {data.wiredMode === 'env' ? ` via ${data.wiredKey}` : ' via /api proxy'}
            </div>
          ) : (
            run?.status !== 'running' && (
              <button
                className="nodrag btn btn--secondary"
                onClick={() => cmd.run('vercel.connectBackend', { blockId: id }).catch(() => {})}
              >
                Connect backend
              </button>
            )
          )}
        </>
      )}
    </div>
  ) : null

  return (
    <div className="node node--vercel">
      <Handle type="target" position={Position.Left} />

      <div className="node-header">
        <DeployIcon />
        <span className="node-title">
          Vercel<small>puts your website online</small>
        </span>
        {auth.status === 'signed-in' && <span className="user-chip">{auth.username}</span>}
      </div>

      <div className="node-body">
        {auth.status === 'loading' && <p className="hint">Checking sign-in…</p>}

        {auth.status === 'signed-out' && (
          <>
            <p className="hint">Sign in once to put your project online.</p>
            <button className="nodrag btn btn--secondary" onClick={signIn}>
              Connect Vercel
            </button>
            {auth.error && <div className="message message--error">{auth.error}</div>}
          </>
        )}

        {auth.status === 'starting' && <div className="status status--busy">Opening Vercel…</div>}

        {auth.status === 'waiting' && (
          <>
            <div className="status status--busy">
              Vercel opened in your browser. Pick your account and press Connect.
            </div>
            <button
              className="nodrag btn btn--ghost"
              onClick={() => window.oneroof.vercel.cancelSignIn()}
            >
              Cancel
            </button>
          </>
        )}

        {auth.status === 'signed-in' && (
          <>
            {!set && projectField}

            {data.url && (
              <a className="repo-link live-url" href={data.url} target="_blank" rel="noreferrer">
                {data.url.replace(/^https:\/\//, '')}
              </a>
            )}

            {!deploying &&
              latest &&
              (BUSY_STATES.includes(latest.state) ? (
                <>
                  <div className="status status--busy">Updating your website…</div>
                  {latest.commitMessage && <p className="hint commit">{latest.commitMessage}</p>}
                  {latest.logs.length > 0 && (
                    <pre className="build-log">{latest.logs.join('\n')}</pre>
                  )}
                </>
              ) : latest.state === 'READY' ? (
                <div className="status status--ok">
                  Live · updated {timeAgo(latest.createdAt)}
                  {latest.commitMessage ? ` · ${latest.commitMessage}` : ''}
                </div>
              ) : latest.state === 'ERROR' ? (
                <>
                  <div className="message message--error">
                    Your latest push didn&apos;t build. The site still shows the previous version.
                  </div>
                  {latest.logs.length > 0 && (
                    <pre className="build-log">{latest.logs.join('\n')}</pre>
                  )}
                </>
              ) : (
                <p className="hint">Latest deploy: {latest.state.toLowerCase()}</p>
              ))}

            {watchError && <p className="hint">Watching deploys: {watchError}</p>}
            {autoNote && <p className="hint">{autoNote}</p>}
            {!data.projectId && (
              <p className="hint">Put it online once, then oneroof keeps an eye on it.</p>
            )}

            {set && backendOk ? (
              <div className="status status--ok">
                Backend connected
                {data.wiredMode === 'env' ? ` via ${data.wiredKey}` : ' via /api proxy'}
              </div>
            ) : (
              backendWire
            )}

            {run?.status === 'running' ? (
              <>
                <div className="status status--busy">{run.message}</div>
                {run.logs.length > 0 && <pre className="build-log">{run.logs.join('\n')}</pre>}
              </>
            ) : run?.status === 'error' && run.code === 'NEEDS_GITHUB_ACCESS' ? (
              <>
                <div className="message message--error">
                  Vercel can&apos;t see this GitHub repo yet. Give it access once, then deploy
                  again.
                </div>
                <button className="nodrag btn btn--secondary" onClick={giveAccess}>
                  Give Vercel access to GitHub
                </button>
              </>
            ) : missing ? (
              <p className="hint hint--todo">{missing}</p>
            ) : (
              <button className="nodrag btn btn--primary" onClick={() => startDeploy()}>
                {data.url ? 'Update my website' : 'Put it online'}
              </button>
            )}

            {run?.status === 'done' && !latest && (
              <div className="message message--ok">
                Live! New pushes to GitHub will deploy automatically.
              </div>
            )}
            {run?.status === 'error' && run.code !== 'NEEDS_GITHUB_ACCESS' && (
              <DeployDoctor
                nodeId={id}
                githubId={source?.type === 'github' ? source.id : undefined}
                message={run.message}
                at={run.at}
              />
            )}

            {set ? (
              <Fold id={id}>
                {projectField}
                {backendOk && backendWire}
                <button className="nodrag btn-link" onClick={signOut}>
                  Sign out
                </button>
              </Fold>
            ) : (
              <button className="nodrag btn-link" onClick={signOut}>
                Sign out
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
