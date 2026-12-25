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

type GithubNodeData = {
  repoName?: string
  description?: string
  visibility?: 'private' | 'public'
  repoUrl?: string
  repoFullName?: string
}
type GithubNodeType = Node<GithubNodeData, 'github'>

type GithubUser = { login: string; name: string | null; avatarUrl: string }

// The node's sign-in status. This is live status, NOT saved in the canvas JSON.
type AuthState =
  | { status: 'loading' }
  | { status: 'signed-out'; error?: string }
  | { status: 'waiting'; userCode: string }
  | { status: 'signed-in'; user: GithubUser }

type CodeNodeData = { folderPath?: string; projectName?: string; isGitRepo?: boolean }

// Live push status (also not saved)
type PushState =
  | { status: 'idle' }
  | { status: 'pushing'; message: string }
  | { status: 'done'; filesChanged: number }
  | { status: 'error'; error: string }

// "My Cool App" -> "my-cool-app" (GitHub-friendly)
const toRepoName = (name: string): string =>
  name
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')

const cleanError = (err: unknown, fallback: string): string =>
  err instanceof Error
    ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : fallback

export default function GithubNode({ id, data }: NodeProps<GithubNodeType>): React.JSX.Element {
  const { updateNodeData, updateEdge } = useReactFlow()
  const [auth, setAuth] = useState<AuthState>({ status: 'loading' })
  const [push, setPush] = useState<PushState>({ status: 'idle' })

  // Which Code node is plugged into our left handle?
  const connections = useNodeConnections({ handleType: 'target' })
  const connection = connections[0]
  const codeNode = useNodesData<Node<CodeNodeData>>(connection?.source ?? '')
  const code = connection ? codeNode?.data : undefined

  // Auto-fill the repo name from the folder name, if the user hasn't typed one
  useEffect(() => {
    if (code?.projectName && !data.repoName) {
      updateNodeData(id, { repoName: toRepoName(code.projectName) })
    }
  }, [code?.projectName, data.repoName, id, updateNodeData])

  // Listen for live progress messages meant for this node
  useEffect(() => {
    return window.oneroof.github.onPushProgress((update) => {
      if (update.nodeId === id) setPush({ status: 'pushing', message: update.message })
    })
  }, [id])

  // On first render, ask main whether someone is already signed in
  useEffect(() => {
    window.oneroof.github
      .getUser()
      .then((user) => setAuth(user ? { status: 'signed-in', user } : { status: 'signed-out' }))
      .catch(() => setAuth({ status: 'signed-out' }))
  }, [])

  async function signIn(): Promise<void> {
    try {
      const { userCode } = await window.oneroof.github.startSignIn()
      setAuth({ status: 'waiting', userCode })
      const user = await window.oneroof.github.finishSignIn()
      setAuth(
        user
          ? { status: 'signed-in', user }
          : { status: 'signed-out', error: 'Could not load your profile' }
      )
    } catch (err) {
      setAuth({ status: 'signed-out', error: cleanError(err, 'Sign-in failed') })
    }
  }

  async function cancel(): Promise<void> {
    await window.oneroof.github.cancelSignIn()
  }

  async function pushCode(): Promise<void> {
    if (!connection || !code?.folderPath || !data.repoName) return
    setPush({ status: 'pushing', message: 'Starting…' })
    try {
      const result = await window.oneroof.github.push({
        nodeId: id,
        folderPath: code.folderPath,
        repoName: data.repoName,
        description: data.description,
        visibility: data.visibility ?? 'private'
      })
      updateNodeData(id, { repoUrl: result.repoUrl, repoFullName: result.fullName })
      updateNodeData(connection.source, { isGitRepo: true })
      updateEdge(connection.edgeId, { style: { stroke: '#3fb950', strokeWidth: 2 } })
      setPush({ status: 'done', filesChanged: result.filesChanged })
    } catch (err) {
      setPush({ status: 'error', error: cleanError(err, 'Push failed') })
    }
  }

  // What's still missing before we can push? (null = ready)
  const missing = !connection
    ? 'Connect a Code block to push'
    : !code?.folderPath
      ? 'Choose a folder in the Code block'
      : !data.repoName
        ? 'Add a repo name'
        : null

  async function signOut(): Promise<void> {
    await window.oneroof.github.signOut()
    setAuth({ status: 'signed-out' })
  }

  return (
    <div className="node">
      <Handle type="target" position={Position.Left} />

      <div className="node-title node-title-row">
        <span>🐙 GitHub</span>
        {auth.status === 'signed-in' && (
          <span className="user-chip">
            <img src={auth.user.avatarUrl} alt="" />
            {auth.user.login}
          </span>
        )}
      </div>

      {auth.status === 'loading' && <small style={{ opacity: 0.6 }}>Checking sign-in…</small>}

      {auth.status === 'signed-out' && (
        <>
          <button className="nodrag" onClick={signIn}>
            Sign in with GitHub
          </button>
          {auth.error && <div className="node-error">{auth.error}</div>}
        </>
      )}

      {auth.status === 'waiting' && (
        <div>
          <div style={{ opacity: 0.8 }}>Enter this code in the GitHub window:</div>
          <div className="device-code">{auth.userCode}</div>
          <small style={{ opacity: 0.6 }}>Already copied, just paste it (Ctrl+V).</small>
          <div style={{ marginTop: 6 }}>
            <button className="nodrag" onClick={cancel}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {auth.status === 'signed-in' && (
        <>
          <input
            className="nodrag"
            placeholder="Repo name"
            value={data.repoName ?? ''}
            onChange={(e) => updateNodeData(id, { repoName: e.target.value })}
          />
          <input
            className="nodrag"
            placeholder="Description (optional)"
            value={data.description ?? ''}
            onChange={(e) => updateNodeData(id, { description: e.target.value })}
          />
          <div className="nodrag visibility">
            <label>
              <input
                type="radio"
                checked={(data.visibility ?? 'private') === 'private'}
                onChange={() => updateNodeData(id, { visibility: 'private' })}
              />
              Private
            </label>
            <label>
              <input
                type="radio"
                checked={data.visibility === 'public'}
                onChange={() => updateNodeData(id, { visibility: 'public' })}
              />
              Public
            </label>
          </div>
          {data.repoUrl && (
            <div className="repo-link">
              ✓{' '}
              <a href={data.repoUrl} target="_blank" rel="noreferrer">
                {data.repoFullName}
              </a>
            </div>
          )}

          {push.status === 'pushing' ? (
            <div className="push-progress">⏳ {push.message}</div>
          ) : missing ? (
            <small style={{ opacity: 0.6, display: 'block', marginBottom: 6 }}>{missing}</small>
          ) : (
            <button className="nodrag push-button" onClick={pushCode}>
              {data.repoUrl ? 'Push changes' : 'Push to GitHub'}
            </button>
          )}

          {push.status === 'done' && (
            <div className="push-done">
              {push.filesChanged > 0
                ? `Pushed ${push.filesChanged} file${push.filesChanged === 1 ? '' : 's'} ✓`
                : 'Already up to date ✓'}
            </div>
          )}
          {push.status === 'error' && <div className="node-error">{push.error}</div>}

          <button className="nodrag link-button" onClick={signOut}>
            Sign out
          </button>
        </>
      )}
    </div>
  )
}
