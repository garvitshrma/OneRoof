import { useCallback, useEffect, useState } from 'react'
import { Handle, Position, useNodeConnections, useNodesData, type Node } from '@xyflow/react'
import { KeyIcon } from './icons'
import * as cmd from '../commands'
import { useRun } from '../stores/runs'

type CodeData = { folderPath?: string }
type VercelData = { projectId?: string; projectName?: string }
type Report = Awaited<ReturnType<typeof window.oneroof.secrets.scan>>

const STATUS_LABEL: Record<string, string> = {
  synced: 'On Vercel',
  missing: 'Not on Vercel',
  changed: 'Changed locally',
  'on-vercel': 'On Vercel',
  local: 'Local only'
}

const cleanError = cmd.cleanError

// Secrets block: reads the .env files of the connected Code block and keeps the
// connected Vercel project in sync. It only ever sees key NAMES, never values.
export default function SecretsNode({ id }: { id: string }): React.JSX.Element {
  const input = useNodeConnections({ handleType: 'target' })
  const output = useNodeConnections({ handleType: 'source' })
  const codeNodes = useNodesData<Node<CodeData>>(input.map((c) => c.source))
  const vercelNodes = useNodesData<Node<VercelData>>(output.map((c) => c.target))
  const folder = codeNodes.find((n) => n.type === 'code')?.data.folderPath
  const vercelNode = vercelNodes.find((n) => n.type === 'vercel')
  const vercel = vercelNode?.data
  const projectId = vercel?.projectId

  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState<string | null>(null) // reading .env / Vercel failed
  // Saving, syncing and removing are commands: their progress lives in the runs store
  const run = useRun(id)
  const busy = run?.status === 'running' ? run.message : null
  const [hideNote, setHideNote] = useState(0) // the done-time of the note the user dismissed
  const note = run?.status === 'done' && run.at !== hideNote ? (run.detail ?? null) : null
  const runError = run?.status === 'error' ? run.message : null
  const [adding, setAdding] = useState(false)
  const [newKey, setNewKey] = useState('')
  const [newValue, setNewValue] = useState('')

  const refresh = useCallback(async () => {
    if (!folder) return
    try {
      setReport(await window.oneroof.secrets.scan(folder, projectId))
      setError(null)
    } catch (err) {
      setError(cleanError(err, 'Could not read your keys'))
    }
  }, [folder, projectId])

  // Re-check when connections change, and whenever the window regains focus
  // (the user may have edited .env in their editor)
  useEffect(() => {
    if (!folder) return
    const run = (): void => void refresh()
    const id = setTimeout(run, 0)
    window.addEventListener('focus', run)
    return () => {
      clearTimeout(id)
      window.removeEventListener('focus', run)
    }
  }, [folder, refresh])

  // After any command on this block finishes, read the keys again
  const finishedAt = run && run.status !== 'running' ? run.at : 0
  useEffect(() => {
    if (!finishedAt) return
    const t = setTimeout(() => void refresh(), 0)
    return () => clearTimeout(t)
  }, [finishedAt, refresh])

  const act = (p: Promise<unknown>): Promise<void> => p.then(() => {}).catch(() => {})

  const toSync =
    report?.keys.filter(
      (k) => k.status === 'missing' || k.status === 'changed' || k.readableOnVercel
    ) ?? []
  const onlyLocking =
    toSync.length > 0 && toSync.every((k) => k.status !== 'missing' && k.status !== 'changed')

  async function sync(): Promise<void> {
    await act(cmd.run('secrets.sync', { blockId: id, keys: toSync.map((k) => k.key) }))
  }

  async function save(): Promise<void> {
    if (!newKey.trim()) return
    await act(cmd.run('secrets.set', { blockId: id, key: newKey.trim(), value: newValue }))
    setNewKey('')
    setNewValue('')
    setAdding(false)
  }

  async function remove(key: string, onVercel: boolean, local: boolean): Promise<void> {
    const places = [local && 'your .env file', onVercel && 'Vercel'].filter(Boolean).join(' and ')
    if (!window.confirm(`Remove ${key} from ${places}?`)) return
    await act(cmd.run('secrets.remove', { blockId: id, key, local, vercel: onVercel }))
  }

  function redeploy(): void {
    if (!vercelNode) return
    cmd.run('vercel.deploy', { blockId: vercelNode.id }).catch(() => {})
    if (run?.status === 'done') setHideNote(run.at)
  }

  return (
    <div className="node node--secrets">
      <Handle type="target" position={Position.Left} />

      <div className="node-header">
        <KeyIcon />
        <span>Secrets</span>
        {folder && (
          <button
            className="nodrag btn-link header-action"
            onClick={() => void refresh()}
            title="Check again"
          >
            Refresh
          </button>
        )}
      </div>

      <div className="node-body">
        {!folder ? (
          <p className="hint hint--todo">Connect a Code block to read its .env keys</p>
        ) : (
          <>
            {report && report.keys.length === 0 && !adding && (
              <p className="hint">
                No keys yet. Add one below and oneroof creates the .env file for you.
              </p>
            )}

            {report && report.keys.length > 0 && (
              <ul className="secret-list">
                {report.keys.map((k) => (
                  <li key={k.key} className={`secret secret--${k.status}`}>
                    <div className="secret-row">
                      <span className="secret-dot" aria-hidden="true" />
                      <code className="secret-key">{k.key}</code>
                      {k.isPublic && <span className="secret-badge">public</span>}
                      <button
                        className="nodrag secret-remove"
                        aria-label={`Remove ${k.key}`}
                        onClick={() =>
                          void remove(
                            k.key,
                            k.status !== 'missing' && k.status !== 'local' && !!projectId,
                            true
                          )
                        }
                      >
                        ×
                      </button>
                    </div>
                    <div className="secret-meta">
                      {projectId ? STATUS_LABEL[k.status] : 'Local only'}
                      {projectId && k.readableOnVercel ? ' (readable, lock it)' : ''} · {k.file}
                    </div>
                    {k.warning && <div className="secret-warning">{k.warning}</div>}
                  </li>
                ))}
              </ul>
            )}

            {report && report.vercelOnly.length > 0 && (
              <div className="secret-extra">
                <div className="field-label">Only on Vercel</div>
                {report.vercelOnly.map((key) => (
                  <div key={key} className="secret-row">
                    <code className="secret-key muted">{key}</code>
                    <button
                      className="nodrag secret-remove"
                      aria-label={`Remove ${key} from Vercel`}
                      onClick={() => void remove(key, true, false)}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}

            {adding ? (
              <div className="secret-add">
                <input
                  className="nodrag"
                  placeholder="KEY_NAME"
                  value={newKey}
                  onChange={(e) =>
                    setNewKey(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))
                  }
                />
                <input
                  className="nodrag"
                  type="password"
                  placeholder="Value"
                  value={newValue}
                  onChange={(e) => setNewValue(e.target.value)}
                />
                <div className="secret-add-actions">
                  <button
                    className="nodrag btn btn--secondary"
                    disabled={!newKey || busy !== null}
                    onClick={() => void save()}
                  >
                    Save to .env
                  </button>
                  <button className="nodrag btn btn--ghost" onClick={() => setAdding(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button className="nodrag btn-link" onClick={() => setAdding(true)}>
                + Add a key
              </button>
            )}

            {projectId && (
              <div className="secret-target">
                Syncs to <strong>{vercel?.projectName || 'your Vercel project'}</strong>
              </div>
            )}

            {!projectId ? (
              <p className="hint hint--todo">
                Connect to a deployed Vercel block to sync these keys
              </p>
            ) : busy && busy.startsWith('Saving keys') ? (
              <div className="status status--busy">Saving keys on Vercel…</div>
            ) : toSync.length > 0 ? (
              <button className="nodrag btn btn--primary" onClick={() => void sync()}>
                {onlyLocking
                  ? `Lock ${toSync.length} key${toSync.length === 1 ? '' : 's'} on Vercel`
                  : `Add ${toSync.length} key${toSync.length === 1 ? '' : 's'} to Vercel`}
              </button>
            ) : report && report.keys.length > 0 ? (
              <div className="status status--ok">Vercel is up to date</div>
            ) : null}

            {note && (
              <div className="message message--ok">
                {note}
                {note.startsWith('Saved on Vercel') && (
                  <button className="nodrag btn-link inline" onClick={redeploy}>
                    Redeploy now
                  </button>
                )}
              </div>
            )}
            {report?.vercelError && (
              <div className="message message--error">{report.vercelError}</div>
            )}
            {error && <div className="message message--error">{error}</div>}
            {runError && <div className="message message--error">{runError}</div>}
          </>
        )}
      </div>

      <Handle type="source" position={Position.Right} />
    </div>
  )
}
