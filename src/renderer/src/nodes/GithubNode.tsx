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
import { RepoIcon } from './icons'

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
      updateEdge(connection.edgeId, { className: 'edge--live' })
      setPush({ status: 'done', filesChanged: result.filesChanged })
      // Let other blocks (like Vercel) know a push just happened
      window.dispatchEvent(
        new CustomEvent('oneroof:pushed', {
          detail: {
            repoFullName: result.fullName,
            branch: result.branch,
            commitSha: result.commitSha
          }
        })
      )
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

  const visibility = data.visibility ?? 'private'

  return (
    <div className="node node--github">
      <Handle type="target" position={Position.Left} />

      <div className="node-header">
        <RepoIcon />
        <span>GitHub</span>
        {auth.status === 'signed-in' && (
          <span className="user-chip" title={auth.user.name ?? auth.user.login}>
            <img src={auth.user.avatarUrl} alt="" />
            {auth.user.login}
          </span>
        )}
      </div>

      <div className="node-body">
        {auth.status === 'loading' && <p className="hint">Checking sign-in…</p>}

        {auth.status === 'signed-out' && (
          <>
            <p className="hint">Sign in once to create repos and push code from here.</p>
            <button className="nodrag btn btn--secondary" onClick={signIn}>
              Sign in with GitHub
            </button>
            {auth.error && <div className="message message--error">{auth.error}</div>}
          </>
        )}

        {auth.status === 'waiting' && (
          <>
            <p className="hint">Paste this code in the GitHub window. It&apos;s already copied.</p>
            <div className="device-code">{auth.userCode}</div>
            <button className="nodrag btn btn--ghost" onClick={cancel}>
              Cancel
            </button>
          </>
        )}

        {auth.status === 'signed-in' && (
          <>
            <label className="field">
              <span className="field-label">Repo name</span>
              <input
                className="nodrag"
                placeholder="my-app"
                value={data.repoName ?? ''}
                onChange={(e) => updateNodeData(id, { repoName: e.target.value })}
              />
            </label>
            <label className="field">
              <span className="field-label">Description (optional)</span>
              <input
                className="nodrag"
                placeholder="What does it do?"
                value={data.description ?? ''}
                onChange={(e) => updateNodeData(id, { description: e.target.value })}
              />
            </label>

            <div className="segmented nodrag" role="radiogroup" aria-label="Visibility">
              {(['private', 'public'] as const).map((option) => (
                <button
                  key={option}
                  role="radio"
                  aria-checked={visibility === option}
                  className={visibility === option ? 'is-active' : ''}
                  onClick={() => updateNodeData(id, { visibility: option })}
                >
                  {option === 'private' ? 'Private' : 'Public'}
                </button>
              ))}
            </div>

            {data.repoUrl && (
              <a className="repo-link" href={data.repoUrl} target="_blank" rel="noreferrer">
                {data.repoFullName}
              </a>
            )}

            {push.status === 'pushing' ? (
              <div className="status status--busy">{push.message}</div>
            ) : missing ? (
              <p className="hint hint--todo">{missing}</p>
            ) : (
              <button className="nodrag btn btn--primary" onClick={pushCode}>
                {data.repoUrl ? 'Push changes' : 'Push to GitHub'}
              </button>
            )}

            {push.status === 'done' && (
              <div className="message message--ok">
                {push.filesChanged > 0
                  ? `Pushed ${push.filesChanged} file${push.filesChanged === 1 ? '' : 's'}`
                  : 'Already up to date'}
              </div>
            )}
            {push.status === 'error' && <div className="message message--error">{push.error}</div>}

            <button className="nodrag btn-link" onClick={signOut}>
              Sign out
            </button>
          </>
        )}
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  )
}
