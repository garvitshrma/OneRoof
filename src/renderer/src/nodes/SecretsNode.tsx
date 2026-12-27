import { useEffect, useState } from 'react'
import { confirmDialog } from '../components/confirm'
import { Handle, Position, useNodeConnections, useNodesData, type Node } from '@xyflow/react'
import { KeyIcon } from './icons'
import * as cmd from '../commands'
import { useRun } from '../stores/runs'

type CodeData = { folderPath?: string }
type TargetData = {
  projectId?: string
  projectName?: string
  serviceId?: string
  serviceName?: string
}
type Report = Awaited<ReturnType<typeof window.oneroof.secrets.scan>>

const statusLabel = (status: string, where: string): string =>
  ({
    synced: `On ${where}`,
    missing: `Not on ${where}`,
    changed: 'Changed locally',
    'on-vercel': `On ${where}`,
    local: 'Local only'
  })[status] ?? status

const cleanError = cmd.cleanError

// Which connected block receives the keys, as plain values
function pickTarget(
  nodes: Array<{ id: string; type?: string; data: TargetData }>,
  pickedId: string | null
): {
  targets: Array<{ id: string; type?: string; data: TargetData }>
  targetNode: { id: string; type?: string; data: TargetData } | undefined
  target: 'vercel' | 'render'
  where: string
  projectId: string | undefined
  targetLabel: string
} {
  const targets = nodes.filter((n) => n.type === 'vercel' || n.type === 'render')
  const targetNode = targets.find((n) => n.id === pickedId) ?? targets[0]
  const target = targetNode?.type === 'render' ? 'render' : 'vercel'
  const where = target === 'render' ? 'Render' : 'Vercel'
  const projectId = target === 'render' ? targetNode?.data.serviceId : targetNode?.data.projectId
  const targetLabel =
    (target === 'render' ? targetNode?.data.serviceName : targetNode?.data.projectName) ||
    `your ${where} project`
  return { targets, targetNode, target, where, projectId, targetLabel }
}

// Secrets block: reads the .env files of the connected Code block and keeps the
// connected Vercel project in sync. It only ever sees key NAMES, never values.
export default function SecretsNode({ id }: { id: string }): React.JSX.Element {
  const input = useNodeConnections({ handleType: 'target' })
  const output = useNodeConnections({ handleType: 'source' })
  const codeNodes = useNodesData<Node<CodeData>>(input.map((c) => c.source))
  const targetNodes = useNodesData<Node<TargetData>>(output.map((c) => c.target))
  const folder = codeNodes.find((n) => n.type === 'code')?.data.folderPath
  // Keys can go to Vercel and/or Render: if both are connected, you pick
  const [targetPick, setTargetPick] = useState<string | null>(null)
  const { targets, targetNode, target, where, projectId, targetLabel } = pickTarget(
    targetNodes,
    targetPick
  )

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

  // Reading the keys: bump `version` to read them again
  const [version, setVersion] = useState(0)
  const refresh = (): void => setVersion((v) => v + 1)
  useEffect(() => {
    if (!folder) return
    let cancelled = false
    window.oneroof.secrets
      .scan(folder, projectId)
      .then((r) => {
        if (cancelled) return
        setReport(r)
        setError(null)
      })
      .catch((err) => !cancelled && setError(cleanError(err, 'Could not read your keys')))
    return () => {
      cancelled = true
    }
  }, [folder, projectId, version])

  // Read again whenever the window regains focus (you may have edited .env)
  useEffect(() => {
    const onFocus = (): void => setVersion((v) => v + 1)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  // After any command on this block finishes, read the keys again
  const finishedAt = run && run.status !== 'running' ? run.at : 0
  useEffect(() => {
    if (!finishedAt) return
    const t = setTimeout(() => setVersion((v) => v + 1), 0)
    return () => clearTimeout(t)
  }, [finishedAt])

  const act = (p: Promise<unknown>): Promise<void> => p.then(() => {}).catch(() => {})

  const toSync =
    report?.keys.filter(
      (k) => k.status === 'missing' || k.status === 'changed' || k.readableOnVercel
    ) ?? []
  const onlyLocking =
    toSync.length > 0 && toSync.every((k) => k.status !== 'missing' && k.status !== 'changed')

  async function sync(): Promise<void> {
    await act(cmd.run('secrets.sync', { blockId: id, keys: toSync.map((k) => k.key), target }))
  }

  async function save(): Promise<void> {
    if (!newKey.trim()) return
    await act(cmd.run('secrets.set', { blockId: id, key: newKey.trim(), value: newValue }))
    setNewKey('')
    setNewValue('')
    setAdding(false)
  }

  async function remove(key: string, onVercel: boolean, local: boolean): Promise<void> {
    const places = [local && 'your .env file', onVercel && where].filter(Boolean).join(' and ')
    const yes = await confirmDialog({
      title: `Remove ${key}?`,
      body: `It will be removed from ${places}. Your app stops seeing it after its next deploy.`,
      confirmLabel: 'Remove key',
      danger: true
    })
    if (!yes) return
    await act(cmd.run('secrets.remove', { blockId: id, key, local, vercel: onVercel, target }))
  }

  function redeploy(): void {
    if (!targetNode) return
    cmd
      .run(target === 'render' ? 'render.deploy' : 'vercel.deploy', { blockId: targetNode.id })
      .catch(() => {})
    if (run?.status === 'done') setHideNote(run.at)
  }

  return (
    <div className="node node--secrets">
      <Handle type="target" position={Position.Left} />

      <div className="node-header">
        <KeyIcon />
        <span className="node-title">
          Secrets<small>your private keys</small>
        </span>
        {folder && (
          <button className="nodrag btn-link header-action" onClick={refresh} title="Check again">
            Refresh
          </button>
        )}
      </div>

      <div className="node-body">
        {!folder ? (
          <p className="hint hint--todo">Connect a Code block to read its .env keys</p>
        ) : (
          <>
            {targets.length > 1 && (
              <div className="segmented nodrag" role="radiogroup" aria-label="Sync keys to">
                {targets.map((t) => (
                  <button
                    key={t.id}
                    role="radio"
                    aria-checked={t.id === targetNode?.id}
                    className={t.id === targetNode?.id ? 'is-active' : ''}
                    onClick={() => setTargetPick(t.id)}
                  >
                    {t.type === 'render' ? 'Render' : 'Vercel'}
                  </button>
                ))}
              </div>
            )}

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
                      {projectId ? statusLabel(k.status, where) : 'Local only'}
                      {projectId && k.readableOnVercel ? ' (readable, lock it)' : ''} · {k.file}
                    </div>
                    {k.warning && <div className="secret-warning">{k.warning}</div>}
                  </li>
                ))}
              </ul>
            )}

            {report && report.vercelOnly.length > 0 && (
              <div className="secret-extra">
                <div className="field-label">Only on {where}</div>
                {report.vercelOnly.map((key) => (
                  <div key={key} className="secret-row">
                    <code className="secret-key muted">{key}</code>
                    <button
                      className="nodrag secret-remove"
                      aria-label={`Remove ${key} from ${where}`}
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
                Syncs to <strong>{targetLabel}</strong>
              </div>
            )}

            {!projectId ? (
              <p className="hint hint--todo">
                Connect to a set-up Vercel or Render block to sync these keys
              </p>
            ) : busy && busy.startsWith('Saving keys') ? (
              <div className="status status--busy">Saving keys on {where}…</div>
            ) : toSync.length > 0 ? (
              <button className="nodrag btn btn--primary" onClick={() => void sync()}>
                {onlyLocking
                  ? `Lock ${toSync.length} key${toSync.length === 1 ? '' : 's'} on Vercel`
                  : `Add ${toSync.length} key${toSync.length === 1 ? '' : 's'} to ${where}`}
              </button>
            ) : report && report.keys.length > 0 ? (
              <div className="status status--ok">{where} is up to date</div>
            ) : null}

            {note && (
              <div className="message message--ok">
                {note}
                {note.startsWith('Saved on') && (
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
