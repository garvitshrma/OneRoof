import { useEffect, useRef, useState } from 'react'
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

type VercelNodeData = {
  projectName?: string
  projectId?: string
  url?: string
}
type VercelNodeType = Node<VercelNodeData, 'vercel'>
type GithubNodeData = { repoName?: string; repoFullName?: string }

// Live status (not saved in the canvas)
type AuthState =
  | { status: 'loading' }
  | { status: 'signed-out'; error?: string }
  | { status: 'starting' }
  | { status: 'waiting' }
  | { status: 'signed-in'; username: string }

type DeployState =
  | { status: 'idle' }
  | { status: 'deploying'; message: string; logs: string[] }
  | { status: 'done' }
  | { status: 'needs-access' }
  | { status: 'error'; error: string }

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

const cleanError = (err: unknown, fallback: string): string =>
  err instanceof Error
    ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : fallback

// "My-App" -> "my-app" (Vercel project names are lowercase)
const toProjectName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')

export default function VercelNode({ id, data }: NodeProps<VercelNodeType>): React.JSX.Element {
  const { updateNodeData, updateEdge } = useReactFlow()
  const [auth, setAuth] = useState<AuthState>({ status: 'loading' })
  const [deploy, setDeploy] = useState<DeployState>({ status: 'idle' })

  const [latest, setLatest] = useState<LatestDeployment>(null)
  const [watchError, setWatchError] = useState<string | null>(null)
  const fastUntil = useRef(0) // poll quickly until this time (e.g. right after a push)
  const [pollKick, setPollKick] = useState(0)
  const [autoNote, setAutoNote] = useState<string | null>(null)
  const reconcileRef = useRef<(branch: string, commitSha: string) => Promise<void>>(async () => {})
  const redeployRef = useRef<() => Promise<void>>(async () => {})

  // Which GitHub block feeds this one?
  // Several blocks can plug in (GitHub, Secrets): find the GitHub one
  const connections = useNodeConnections({ handleType: 'target' })
  const sources = useNodesData<Node<GithubNodeData>>(connections.map((c) => c.source))
  const source = sources.find((n) => n.type === 'github') ?? sources[0]
  const connection = connections.find((c) => c.source === source?.id)
  const github = connection && source?.type === 'github' ? source.data : undefined

  useEffect(() => {
    window.oneroof.vercel
      .getUser()
      .then((user) =>
        setAuth(user ? { status: 'signed-in', username: user.username } : { status: 'signed-out' })
      )
      .catch(() => setAuth({ status: 'signed-out' }))
  }, [])

  // Auto-fill the project name from the repo name
  useEffect(() => {
    const repo = github?.repoFullName?.split('/')[1] ?? github?.repoName
    if (repo && !data.projectName) updateNodeData(id, { projectName: toProjectName(repo) })
  }, [github?.repoFullName, github?.repoName, data.projectName, id, updateNodeData])

  // Live progress messages for this block
  useEffect(() => {
    return window.oneroof.vercel.onDeployProgress((update) => {
      if (update.nodeId !== id) return
      setDeploy((prev) => ({
        status: 'deploying',
        message: update.message,
        logs: update.logs?.length ? update.logs : prev.status === 'deploying' ? prev.logs : []
      }))
    })
  }, [id])

  // Watch the latest deploy. Adaptive polling: every 3s while something is
  // building or just after a push, every 15s otherwise, and never while the
  // window is hidden (saves API calls and respects Vercel's rate limits).
  useEffect(() => {
    if (auth.status !== 'signed-in' || !data.projectId || deploy.status === 'deploying') return
    const projectId = data.projectId
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async (): Promise<void> => {
      let busy = false
      if (document.visibilityState === 'visible') {
        try {
          const d = await window.oneroof.vercel.latestDeployment(projectId)
          if (cancelled) return
          setLatest(d)
          setWatchError(d ? null : 'No deploys found for this project yet')
          busy = !!d && BUSY_STATES.includes(d.state)
        } catch (err) {
          setWatchError(cleanError(err, 'Could not check the latest deploy'))
        }
      }
      if (cancelled) return
      const fast = busy || Date.now() < fastUntil.current
      timer = setTimeout(tick, fast ? 3000 : 15000)
    }
    tick()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [auth.status, data.projectId, deploy.status, pollKick])

  // Reconciliation: after a push, make sure THAT commit actually gets deployed.
  // Vercel normally deploys pushes by itself; if it hasn't started within ~25s,
  // oneroof starts the deploy for that exact commit.
  useEffect(() => {
    reconcileRef.current = async (branch, commitSha) => {
      if (!data.projectId) return
      try {
        const d = await window.oneroof.vercel.latestDeployment(data.projectId)
        if (d?.commitSha === commitSha) return // Vercel picked it up
      } catch {
        // can't check right now: try deploying anyway
      }
      setAutoNote("Vercel didn't start a deploy for your push, so oneroof started it.")
      await startDeploy({ branch, commitSha })
    }
    redeployRef.current = async () => {
      setAutoNote('Redeploying so your new keys take effect.')
      await startDeploy()
    }
  })

  // When our GitHub block pushes, watch closely and schedule the check
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = []
    const onPushed = (e: Event): void => {
      const detail = (e as CustomEvent<{ repoFullName: string; branch: string; commitSha: string }>)
        .detail
      if (!detail || detail.repoFullName !== github?.repoFullName) return
      setAutoNote(null)
      fastUntil.current = Date.now() + 3 * 60 * 1000
      setPollKick((k) => k + 1)
      timers.push(setTimeout(() => reconcileRef.current(detail.branch, detail.commitSha), 25000))
    }
    window.addEventListener('oneroof:pushed', onPushed)
    return () => {
      window.removeEventListener('oneroof:pushed', onPushed)
      timers.forEach(clearTimeout)
    }
  }, [github?.repoFullName])

  // The Secrets block asks for a redeploy after keys change
  useEffect(() => {
    const onRedeploy = (e: Event): void => {
      const pid = (e as CustomEvent<{ projectId: string }>).detail?.projectId
      if (pid && pid === data.projectId) void redeployRef.current()
    }
    window.addEventListener('oneroof:redeploy', onRedeploy)
    return () => window.removeEventListener('oneroof:redeploy', onRedeploy)
  }, [data.projectId])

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

  async function startDeploy(commit?: { branch: string; commitSha: string }): Promise<void> {
    if (!connection || !github?.repoFullName || !data.projectName) return
    setDeploy({ status: 'deploying', message: 'Starting…', logs: [] })
    try {
      const result = await window.oneroof.vercel.deploy({
        nodeId: id,
        projectName: data.projectName,
        repoFullName: github.repoFullName,
        ...commit
      })
      updateNodeData(id, {
        projectId: result.projectId,
        projectName: result.projectName,
        url: result.url
      })
      updateEdge(connection.edgeId, { className: 'edge--live' })
      setDeploy({ status: 'done' })
    } catch (err) {
      const message = cleanError(err, 'Deploy failed')
      setDeploy(
        message === 'NEEDS_GITHUB_ACCESS'
          ? { status: 'needs-access' }
          : { status: 'error', error: message }
      )
    }
  }

  async function giveAccess(): Promise<void> {
    await window.oneroof.vercel.openGithubAccess()
    setDeploy({ status: 'idle' }) // window closed: let them try again
  }

  // What's still missing before we can deploy? (null = ready)
  const missing = !connection
    ? 'Connect a GitHub block to deploy'
    : source?.type !== 'github'
      ? 'Vercel deploys from GitHub. Connect a GitHub block here.'
      : !github?.repoFullName
        ? 'Push to GitHub first'
        : !data.projectName
          ? 'Add a project name'
          : null

  return (
    <div className="node node--vercel">
      <Handle type="target" position={Position.Left} />

      <div className="node-header">
        <DeployIcon />
        <span>Vercel</span>
        {auth.status === 'signed-in' && <span className="user-chip">{auth.username}</span>}
      </div>

      <div className="node-body">
        {auth.status === 'loading' && <p className="hint">Checking sign-in…</p>}

        {auth.status === 'signed-out' && (
          <>
            <p className="hint">Sign in once to put your project online.</p>
            <button className="nodrag btn btn--secondary" onClick={signIn}>
              Sign in with Vercel
            </button>
            {auth.error && <div className="message message--error">{auth.error}</div>}
          </>
        )}

        {auth.status === 'starting' && <div className="status status--busy">Opening Vercel…</div>}

        {auth.status === 'waiting' && (
          <>
            <div className="status status--busy">Approve oneroof in the Vercel window</div>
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
            <label className="field">
              <span className="field-label">Project name</span>
              <input
                className="nodrag"
                placeholder="my-app"
                value={data.projectName ?? ''}
                onChange={(e) => updateNodeData(id, { projectName: e.target.value })}
              />
            </label>

            {data.url && (
              <a className="repo-link live-url" href={data.url} target="_blank" rel="noreferrer">
                {data.url.replace(/^https:\/\//, '')}
              </a>
            )}

            {deploy.status !== 'deploying' &&
              latest &&
              (BUSY_STATES.includes(latest.state) ? (
                <>
                  <div className="status status--busy">Deploying your latest push…</div>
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
            {!data.projectId && <p className="hint">Deploy once to start watching this project.</p>}

            {deploy.status === 'deploying' ? (
              <>
                <div className="status status--busy">{deploy.message}</div>
                {deploy.logs.length > 0 && (
                  <pre className="build-log">{deploy.logs.join('\n')}</pre>
                )}
              </>
            ) : deploy.status === 'needs-access' ? (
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
                {data.url ? 'Deploy again' : 'Deploy'}
              </button>
            )}

            {deploy.status === 'done' && !latest && (
              <div className="message message--ok">
                Live! New pushes to GitHub will deploy automatically.
              </div>
            )}
            {deploy.status === 'error' && (
              <div className="message message--error build-error">{deploy.error}</div>
            )}

            <button className="nodrag btn-link" onClick={signOut}>
              Sign out
            </button>
          </>
        )}
      </div>
    </div>
  )
}
