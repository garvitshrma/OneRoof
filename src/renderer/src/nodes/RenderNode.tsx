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
import { ServerIcon } from './icons'
import * as cmd from '../commands'
import { setRun, useRun, useRuns } from '../stores/runs'
import { recall, remember } from '../stores/remember'

type RenderData = {
  serviceName?: string
  rootDir?: string
  runtime?: 'node' | 'python'
  buildCommand?: string
  startCommand?: string
  serviceId?: string
  url?: string | null
  dashboardUrl?: string | null
}
type RenderNodeType = Node<RenderData, 'render'>
type GithubData = { repoName?: string; repoFullName?: string }
type CodeData = { folderPath?: string }

type Auth =
  | { status: 'loading' }
  | { status: 'signed-out'; error?: string }
  | { status: 'saving' }
  | { status: 'signed-in'; name: string }

type Deploy = Awaited<ReturnType<typeof window.oneroof.render.latestDeploy>>
type Service = Awaited<ReturnType<typeof window.oneroof.render.listServices>>[number]

const BUSY = ['created', 'build_in_progress', 'update_in_progress', 'pre_deploy_in_progress']
const FAILED = ['build_failed', 'update_failed', 'pre_deploy_failed']

function timeAgo(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}

const toServiceName = (repo: string): string =>
  `${repo
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')}-api`.slice(0, 60)

// Render block: a backend (web service) built from the connected GitHub repo
export default function RenderNode({ id, data }: NodeProps<RenderNodeType>): React.JSX.Element {
  const { updateNodeData, updateEdge } = useReactFlow()
  const [auth, setAuth] = useState<Auth>(() => recall<Auth>('auth:render') ?? { status: 'loading' })
  const [key, setKey] = useState('')
  const [mode, setMode] = useState<'new' | 'existing'>('new')
  const [services, setServices] = useState<Service[] | null>(null)
  const [pick, setPick] = useState('')
  const [latest, setLatest] = useState<Deploy>(() =>
    data.serviceId ? (recall<Deploy>(`render:${data.serviceId}`) ?? null) : null
  )
  const [watchError, setWatchError] = useState<string | null>(null)

  const run = useRun(id)
  const fastUntil = useRuns((s) => s.fastUntil[id] ?? 0)
  const busy = run?.status === 'running'

  // Which GitHub block feeds this one (and its Code block, for the folder)
  const connections = useNodeConnections({ handleType: 'target' })
  const sources = useNodesData<Node<GithubData>>(connections.map((c) => c.source))
  const ghNode = sources.find((n) => n.type === 'github')
  const ghEdge = connections.find((c) => c.source === ghNode?.id)
  const github = ghNode?.data
  // React Flow throws for an empty id, so with no GitHub block we ask about
  // ourselves instead (which finds no Code block, as it should)
  const ghIn = useNodeConnections({ id: ghNode?.id ?? id, handleType: 'target' })
  const codeNodes = useNodesData<Node<CodeData>>(ghIn.map((c) => c.source))
  const folder = codeNodes.find((n) => n.type === 'code')?.data.folderPath

  // Signed in? On first render, and whenever someone signs in or out anywhere
  useEffect(() => {
    const load = (): void => {
      window.oneroof.render
        .getUser()
        .then((u) =>
          setAuth(
            remember<Auth>(
              'auth:render',
              u ? { status: 'signed-in', name: u.name } : { status: 'signed-out' }
            )
          )
        )
        .catch(() => setAuth({ status: 'signed-out' }))
    }
    load()
    return window.oneroof.accounts.onChanged((s) => s === 'render' && load())
  }, [])

  // Fill in sensible defaults from the repo and the folder's files
  useEffect(() => {
    const repo = github?.repoFullName?.split('/')[1] ?? github?.repoName
    if (repo && !data.serviceName) updateNodeData(id, { serviceName: toServiceName(repo) })
  }, [github?.repoFullName, github?.repoName, data.serviceName, id, updateNodeData])

  useEffect(() => {
    if (!folder || data.runtime || data.serviceId) return
    window.oneroof.render
      .detect(folder)
      .then((d) => {
        if (!d.runtime) return
        updateNodeData(id, {
          rootDir: d.rootDir,
          runtime: d.runtime,
          buildCommand: d.buildCommand,
          startCommand: d.startCommand
        })
      })
      .catch(() => {})
  }, [folder, data.runtime, data.serviceId, id, updateNodeData])

  // Watch the latest deploy: fast while building or right after a push
  useEffect(() => {
    if (auth.status !== 'signed-in' || !data.serviceId || busy) return
    const serviceId = data.serviceId
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async (): Promise<void> => {
      let building = false
      if (document.visibilityState === 'visible') {
        try {
          const d = await window.oneroof.render.latestDeploy(serviceId)
          if (cancelled) return
          setLatest(remember(`render:${serviceId}`, d))
          setWatchError(null)
          building = !!d && BUSY.includes(d.status)
        } catch (err) {
          setWatchError(cmd.cleanError(err, 'Could not check Render'))
        }
      }
      if (cancelled) return
      timer = setTimeout(tick, building || Date.now() < fastUntil ? 4000 : 20000)
    }
    tick()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [auth.status, data.serviceId, busy, fastUntil])

  // The line from GitHub mirrors the backend's health
  useEffect(() => {
    if (!ghEdge?.edgeId || !latest) return
    if (latest.status === 'live') updateEdge(ghEdge.edgeId, { className: 'edge--live' })
    if (FAILED.includes(latest.status)) updateEdge(ghEdge.edgeId, { className: 'edge--error' })
  }, [latest, ghEdge?.edgeId, updateEdge])

  async function saveKey(): Promise<void> {
    setAuth({ status: 'saving' })
    try {
      const u = await window.oneroof.render.setKey(key)
      setKey('')
      setAuth({ status: 'signed-in', name: u.name })
    } catch (err) {
      setAuth({ status: 'signed-out', error: cmd.cleanError(err, 'Could not save the key') })
    }
  }

  // Opens Render's key page in the browser; copying the key there is enough
  async function getKey(): Promise<void> {
    const u = await window.oneroof.render.openKeys().catch(() => null)
    if (u) setAuth({ status: 'signed-in', name: u.name })
  }

  async function loadServices(): Promise<void> {
    setServices(null)
    try {
      setServices(await window.oneroof.render.listServices())
    } catch (err) {
      setRun(id, { status: 'error', at: Date.now(), message: cmd.cleanError(err) })
      setServices([])
    }
  }

  function connectExisting(): void {
    const s = services?.find((x) => x.id === pick)
    if (!s) return
    updateNodeData(id, {
      serviceId: s.id,
      serviceName: s.name,
      url: s.url,
      dashboardUrl: s.dashboardUrl
    })
    setRun(id, undefined)
  }

  const missing = !ghNode
    ? 'Connect a GitHub block to build your backend from it'
    : !github?.repoFullName
      ? 'Save your code to GitHub first'
      : !folder
        ? 'The GitHub block needs a Code block with a folder'
        : null
  const ready =
    !!data.serviceName &&
    !!data.runtime &&
    !!data.buildCommand?.trim() &&
    !!data.startCommand?.trim()

  return (
    <div className="node node--render">
      <Handle type="target" position={Position.Left} />

      <div className="node-header">
        <ServerIcon />
        <span className="node-title">
          Render<small>runs your backend</small>
        </span>
        {auth.status === 'signed-in' && <span className="user-chip">{auth.name}</span>}
      </div>

      <div className="node-body">
        {auth.status === 'loading' && <p className="hint">Checking sign-in…</p>}

        {(auth.status === 'signed-out' || auth.status === 'saving') && (
          <>
            <p className="hint">
              Render runs your backend. Create an API key in Render (opens in your browser) and copy
              it: oneroof picks it up by itself. Or paste it here.
            </p>
            <button className="nodrag btn-link" onClick={() => void getKey()}>
              Get an API key
            </button>
            <input
              className="nodrag"
              type="password"
              placeholder="rnd_…"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && key && void saveKey()}
            />
            <button
              className="nodrag btn btn--secondary"
              disabled={!key || auth.status === 'saving'}
              onClick={saveKey}
            >
              {auth.status === 'saving' ? 'Checking…' : 'Save key'}
            </button>
            {auth.status === 'signed-out' && auth.error && (
              <div className="message message--error">{auth.error}</div>
            )}
          </>
        )}

        {auth.status === 'signed-in' && !data.serviceId && (
          <>
            <div className="segmented nodrag" role="radiogroup" aria-label="Backend source">
              {(['new', 'existing'] as const).map((m) => (
                <button
                  key={m}
                  role="radio"
                  aria-checked={mode === m}
                  className={mode === m ? 'is-active' : ''}
                  onClick={() => {
                    setMode(m)
                    if (m === 'existing' && services === null) void loadServices()
                  }}
                >
                  {m === 'new' ? 'New backend' : 'Use existing'}
                </button>
              ))}
            </div>

            {mode === 'new' &&
              (missing ? (
                <p className="hint hint--todo">{missing}</p>
              ) : (
                <div className="render-fields">
                  <label className="field">
                    <span className="field-label">Service name</span>
                    <input
                      className="nodrag"
                      value={data.serviceName ?? ''}
                      onChange={(e) => updateNodeData(id, { serviceName: e.target.value })}
                    />
                  </label>
                  <div className="render-row">
                    <label className="field">
                      <span className="field-label">Backend folder</span>
                      <input
                        className="nodrag"
                        placeholder="(repo root)"
                        value={data.rootDir ?? ''}
                        onChange={(e) => updateNodeData(id, { rootDir: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">Runtime</span>
                      <select
                        className="nodrag"
                        value={data.runtime ?? ''}
                        onChange={(e) =>
                          updateNodeData(id, { runtime: e.target.value as 'node' | 'python' })
                        }
                      >
                        <option value="" disabled>
                          Choose
                        </option>
                        <option value="node">Node</option>
                        <option value="python">Python</option>
                      </select>
                    </label>
                  </div>
                  <label className="field">
                    <span className="field-label">Build command</span>
                    <input
                      className="nodrag"
                      value={data.buildCommand ?? ''}
                      onChange={(e) => updateNodeData(id, { buildCommand: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">Start command</span>
                    <input
                      className="nodrag"
                      value={data.startCommand ?? ''}
                      onChange={(e) => updateNodeData(id, { startCommand: e.target.value })}
                    />
                  </label>
                  {busy ? (
                    <>
                      <div className="status status--busy">{run.message}</div>
                      {run.message.includes('browser') && (
                        <button className="nodrag btn-link" onClick={() => cmd.cancelWaiting(id)}>
                          Cancel
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      className="nodrag btn btn--primary"
                      disabled={!ready}
                      onClick={() => cmd.run('render.create', { blockId: id }).catch(() => {})}
                    >
                      Create backend on Render (free)
                    </button>
                  )}
                  <p className="hint">
                    oneroof adds a render.yaml to your repo and opens Render in your browser so you
                    can approve it once.
                  </p>
                </div>
              ))}

            {mode === 'existing' && (
              <>
                {services === null ? (
                  <p className="hint">Loading your Render services…</p>
                ) : services.length === 0 ? (
                  <p className="hint">No web services on this Render account yet.</p>
                ) : (
                  <>
                    <select
                      className="nodrag"
                      value={pick}
                      onChange={(e) => setPick(e.target.value)}
                    >
                      <option value="" disabled>
                        Choose a service
                      </option>
                      {services.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                          {s.repo ? ` (${s.repo.replace('https://github.com/', '')})` : ''}
                        </option>
                      ))}
                    </select>
                    <button
                      className="nodrag btn btn--secondary"
                      disabled={!pick}
                      onClick={connectExisting}
                    >
                      Connect
                    </button>
                  </>
                )}
              </>
            )}
          </>
        )}

        {auth.status === 'signed-in' && data.serviceId && (
          <>
            {data.url && (
              <a className="repo-link live-url" href={data.url} target="_blank" rel="noreferrer">
                {data.url.replace(/^https:\/\//, '')}
              </a>
            )}

            {!busy &&
              latest &&
              (BUSY.includes(latest.status) ? (
                <>
                  <div className="status status--busy">Building your backend…</div>
                  {latest.commitMessage && <p className="hint commit">{latest.commitMessage}</p>}
                </>
              ) : latest.status === 'live' ? (
                <div className="status status--ok">
                  Live · updated {timeAgo(latest.createdAt)}
                  {latest.commitMessage ? ` · ${latest.commitMessage}` : ''}
                </div>
              ) : FAILED.includes(latest.status) ? (
                <div className="message message--error">
                  The latest deploy failed. The previous version is still running.
                  {data.dashboardUrl && (
                    <a
                      className="btn-link inline"
                      href={data.dashboardUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      See logs
                    </a>
                  )}
                </div>
              ) : (
                <p className="hint">Latest deploy: {latest.status.replace(/_/g, ' ')}</p>
              ))}

            {watchError && <p className="hint">Watching deploys: {watchError}</p>}

            {busy ? (
              <div className="status status--busy">{run.message}</div>
            ) : (
              <button
                className="nodrag btn btn--primary"
                onClick={() => cmd.run('render.deploy', { blockId: id }).catch(() => {})}
              >
                Update my backend
              </button>
            )}
            <p className="hint">
              Free backends sleep after 15 minutes without visits, so the first request after a
              pause is slow.
            </p>
            <button
              className="nodrag btn-link"
              onClick={() => {
                updateNodeData(id, {
                  serviceId: undefined,
                  url: undefined,
                  dashboardUrl: undefined
                })
                setLatest(null)
              }}
            >
              Disconnect this service
            </button>
          </>
        )}

        {run?.status === 'done' && run.detail && !busy && (
          <div className="message message--ok">{run.detail}</div>
        )}
        {run?.status === 'error' && <div className="message message--error">{run.message}</div>}

        {auth.status === 'signed-in' && (
          <button
            className="nodrag btn-link"
            onClick={async () => {
              await window.oneroof.render.signOut()
              setAuth({ status: 'signed-out' })
            }}
          >
            Sign out
          </button>
        )}
      </div>

      {/* Output: draw a line to a Vercel block so the website knows where this backend is */}
      <Handle type="source" position={Position.Right} />
    </div>
  )
}
