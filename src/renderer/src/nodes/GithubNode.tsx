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
import * as cmd from '../commands'
import { setRun, useRun } from '../stores/runs'
import { recall, remember } from '../stores/remember'
import Fold from './Fold'

type GithubNodeData = {
  repoName?: string
  description?: string
  visibility?: 'private' | 'public'
  repoUrl?: string
  repoFullName?: string
  commitMessage?: string
  noteByOneroof?: boolean // the note came from "Write it for me"
}
type GithubNodeType = Node<GithubNodeData, 'github'>

type GithubUser = { login: string; name: string | null; avatarUrl: string }

// The node's sign-in status. This is live status, NOT saved in the canvas JSON.
type AuthState =
  | { status: 'loading' }
  | { status: 'signed-out'; error?: string; why?: string | null }
  | { status: 'waiting'; userCode: string }
  | { status: 'signed-in'; user: GithubUser }

type CodeNodeData = { folderPath?: string; projectName?: string; isGitRepo?: boolean }

// "My Cool App" -> "my-cool-app" (GitHub-friendly)
const toRepoName = (name: string): string =>
  name
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')

const cleanError = cmd.cleanError

export default function GithubNode({ id, data }: NodeProps<GithubNodeType>): React.JSX.Element {
  const { updateNodeData } = useReactFlow()
  const [auth, setAuth] = useState<AuthState>(
    () => recall<AuthState>('auth:github') ?? { status: 'loading' }
  )
  // Push progress lives in the shared runs store, so it shows up here even
  // when the AI (not this button) started the push
  const push = useRun(id)
  const [writing, setWriting] = useState<'busy' | string | null>(null) // null, busy, or a hint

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

  // Ask main whether someone is signed in: on first render, and again whenever
  // someone signs in or out anywhere (Settings, the setup, another block)
  useEffect(() => {
    const load = (): void => {
      window.oneroof.github
        .getUser()
        .then(async (user) => {
          if (user) return setAuth(remember('auth:github', { status: 'signed-in', user }))
          const why = await window.oneroof.github.signedOutReason().catch(() => null)
          setAuth(remember<AuthState>('auth:github', { status: 'signed-out', why }))
        })
        .catch(() => setAuth({ status: 'signed-out' }))
    }
    load()
    return window.oneroof.accounts.onChanged((s) => s === 'github' && load())
  }, [])

  // An old "sign in first" error means nothing once signed in
  const signedIn = auth.status === 'signed-in'
  useEffect(() => {
    if (signedIn && push?.status === 'error' && /sign.?in/i.test(push.message ?? '')) {
      setRun(id, undefined)
    }
  }, [signedIn, push, id])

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

  function pushCode(): void {
    // Errors also land in the runs store, which this block displays
    cmd.run('github.push', { blockId: id }).catch(() => {})
  }

  // "Write it for me": oneroof suggests a note; the person can still edit it
  async function suggestNote(): Promise<void> {
    if (!code?.folderPath) return
    setWriting('busy')
    try {
      const { message, files, why } = await window.oneroof.github.suggestMessage(code.folderPath)
      if (!files) {
        setWriting('Nothing has changed since the last save')
        return
      }
      updateNodeData(id, { commitMessage: message, noteByOneroof: true })
      setWriting(why ?? null)
    } catch (err) {
      setWriting(cleanError(err, 'Could not write a note'))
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

  // The repo's details: filled in the first time, then folded under Settings
  const repoFields = (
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
    </>
  )

  return (
    <div className="node node--github">
      <Handle type="target" position={Position.Left} />

      <div className="node-header">
        <RepoIcon />
        <span className="node-title">
          GitHub<small>keeps a safe copy</small>
        </span>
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
            <p className="hint">
              {auth.why ?? 'Sign in once to create repos and push code from here.'}
            </p>
            <button className="nodrag btn btn--secondary" onClick={signIn}>
              Sign in with GitHub
            </button>
            {auth.error && <div className="message message--error">{auth.error}</div>}
          </>
        )}

        {auth.status === 'waiting' && (
          <>
            <p className="hint">
              GitHub opened in your browser. Paste this code there (it&apos;s already copied).
            </p>
            <div className="device-code">{auth.userCode}</div>
            <button className="nodrag btn btn--ghost" onClick={cancel}>
              Cancel
            </button>
          </>
        )}

        {auth.status === 'signed-in' && (
          <>
            {/* First time: the repo's details. After that they're folded under Settings */}
            {!data.repoUrl && repoFields}

            {data.repoUrl && (
              <a className="repo-link" href={data.repoUrl} target="_blank" rel="noreferrer">
                {data.repoFullName}
                <small>{visibility === 'private' ? 'Private' : 'Public'}</small>
              </a>
            )}

            {push?.status === 'running' ? (
              <div className="status status--busy">{push.message}</div>
            ) : missing ? (
              <p className="hint hint--todo">{missing}</p>
            ) : (
              <button className="nodrag btn btn--primary" onClick={pushCode}>
                {data.repoUrl ? 'Save to GitHub' : 'Save my code to GitHub'}
              </button>
            )}

            {push?.status === 'done' && push.detail && (
              <div className="message message--ok">{push.detail}</div>
            )}
            {push?.status === 'error' && (
              <div className="message message--error">{push.message}</div>
            )}

            {data.repoUrl ? (
              <Fold id={id}>
                {repoFields}
                {push?.status !== 'running' && !missing && (
                  <label className="field">
                    <span className="field-label commit-label">
                      Commit message
                      <button
                        type="button"
                        className="nodrag btn-link commit-write"
                        disabled={writing === 'busy'}
                        onClick={() => void suggestNote()}
                        title="oneroof looks at what changed and writes a note you can edit"
                      >
                        {writing === 'busy' ? 'Writing…' : '✨ Write it for me'}
                      </button>
                    </span>
                    <textarea
                      className="nodrag commit-input"
                      rows={2}
                      placeholder="What changed? Leave it empty and oneroof writes one"
                      value={data.commitMessage ?? ''}
                      maxLength={500}
                      onChange={(e) =>
                        updateNodeData(id, {
                          commitMessage: e.target.value,
                          // Edited is still co-written; cleared and retyped is the person's own
                          ...(e.target.value.trim() ? {} : { noteByOneroof: false })
                        })
                      }
                      onKeyDown={(e) => {
                        // Ctrl+Enter pushes, like committing in an editor
                        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                          e.preventDefault()
                          pushCode()
                        }
                      }}
                    />
                    {writing && writing !== 'busy' && <span className="hint">{writing}</span>}
                  </label>
                )}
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
      <Handle type="source" position={Position.Right} />
    </div>
  )
}
