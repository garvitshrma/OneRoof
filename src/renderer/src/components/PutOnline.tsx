import { useEffect, useMemo, useRef, useState } from 'react'
import type { Edge, Node } from '@xyflow/react'
import { cancelWaiting, cleanError } from '../commands'
import { useRun } from '../stores/runs'
import { findChain, isOnline, liveLinks, planSteps, type Step } from '../setup/putOnline'
import { focusBlock, fitAll } from '../setup/camera'

// The checklist for one project: saves the code and does every step needed to
// have it online, in order. Opened from a project frame's button, or started
// by itself right after setup. Running it again only does what changed.

type Status = 'waiting' | 'running' | 'done' | 'skipped' | 'error'
type Row = { key: string; label: string; blockId: string; status: Status; detail?: string }
export type PutSignal = { n: number; codeId: string | null; auto: boolean; message?: string }
export type PutProgress = {
  codeId: string
  index: number
  total: number
  step: string
  blockId: string
  state: 'running' | 'error' | 'done'
  error?: string
}

const toRows = (steps: Step[]): Row[] =>
  steps.map((s) => ({ key: s.key, label: s.label, blockId: s.blockId, status: 'waiting' }))

export default function PutOnline({
  nodes,
  edges,
  signal,
  onBusy,
  onProgress
}: {
  nodes: Node[]
  edges: Edge[]
  signal: PutSignal // bump n to open (and with auto, start) for a project
  onBusy: (codeId: string | null) => void
  onProgress?: (p: PutProgress) => void // for the quick tab
}): React.JSX.Element | null {
  const [codeId, setCodeId] = useState<string | null>(null)
  const graph = useMemo(() => ({ nodes, edges }), [nodes, edges])
  const chain = useMemo(() => (codeId ? findChain(codeId, graph) : null), [codeId, graph])
  const online = useMemo(() => (codeId ? isOnline(codeId, graph) : false), [codeId, graph])

  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<Row[]>([])
  const [steps, setSteps] = useState<Step[]>([])
  const [running, setRunning] = useState(false)
  const [failedAt, setFailedAt] = useState<number | null>(null)
  const [finished, setFinished] = useState(false)
  const [message, setMessage] = useState('')
  const goRef = useRef<(from?: number, id?: string, note?: string) => Promise<void>>(async () => {})

  // A frame's button (or setup) asked for this project
  useEffect(() => {
    if (signal.n === 0 || !signal.codeId) return
    const id = signal.codeId
    setTimeout(() => {
      if (running) return // one run at a time
      setCodeId(id)
      setFinished(false)
      setFailedAt(null)
      setOpen(true)
      if (signal.auto) void goRef.current(0, id, signal.message)
    }, 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signal.n])

  // Keep the list in step with the canvas while nothing is running
  useEffect(() => {
    if (running || finished || failedAt !== null || !codeId) return
    const next = planSteps(codeId, graph)
    setTimeout(() => {
      setSteps(next)
      setRows(toRows(next))
    }, 0)
  }, [codeId, graph, running, finished, failedAt])

  const patch = (i: number, p: Partial<Row>): void =>
    setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...p } : r)))

  async function go(from = 0, id = codeId ?? undefined, noteFromQuick?: string): Promise<void> {
    if (!id) return
    // Fresh plan on a new run; resume the same plan on Try again
    let plan = steps
    if (from === 0) {
      plan = planSteps(id)
      setSteps(plan)
      setRows(toRows(plan))
    }
    setRunning(true)
    onBusy(id)
    setFinished(false)
    setFailedAt(null)
    const note = (noteFromQuick ?? message).trim()
    const report = (p: Omit<PutProgress, 'codeId' | 'total'>): void =>
      onProgress?.({ ...p, codeId: id, total: plan.length })
    for (let i = from; i < plan.length; i++) {
      const s = plan[i]
      patch(i, { status: 'running', detail: undefined })
      report({ index: i, step: s.label, blockId: s.blockId, state: 'running' })
      try {
        const why = await s.skipReason().catch(() => null)
        if (why) {
          patch(i, { status: 'skipped', detail: why })
          continue
        }
        // Show the block that's doing the work
        focusBlock(s.blockId, { zoom: 0.9, duration: 450 })
        await s.go(s.key === 'push' && note ? note : undefined)
        patch(i, { status: 'done' })
      } catch (err) {
        patch(i, { status: 'error', detail: cleanError(err) })
        report({
          index: i,
          step: s.label,
          blockId: s.blockId,
          state: 'error',
          error: cleanError(err)
        })
        setFailedAt(i)
        setRunning(false)
        onBusy(null)
        return
      }
    }
    setMessage('')
    const last = plan[plan.length - 1]
    report({ index: plan.length - 1, step: 'Done', blockId: last?.blockId ?? '', state: 'done' })
    setRunning(false)
    onBusy(null)
    setFinished(true)
    fitAll()
  }
  useEffect(() => {
    goRef.current = go
  })

  function close(): void {
    setOpen(false)
    setFinished(false)
    setFailedAt(null)
  }

  if (!open || !chain || !codeId) return null

  const hosts = !!(chain.vercel || chain.render)
  const label = !hosts ? 'Save to GitHub' : online ? 'Save and update' : 'Put it online'
  const title = (chain.code.data as { projectName?: string }).projectName ?? 'Project'
  const links = finished ? liveLinks(codeId) : {}

  return (
    <div className="put-online">
      <div className="put-card" role="region" aria-label={`${label}: ${title}`}>
        <header className="put-head">
          <div>
            <span className="put-project">{title}</span>
            <strong>{finished ? (hosts ? 'You’re online' : 'Saved to GitHub') : label}</strong>
            <span>
              {finished
                ? hosts
                  ? 'Everything is done. Changes you save later go live the same way.'
                  : 'Your code is safe on GitHub. Save again after changes.'
                : running
                  ? 'Working through the list. You can keep using oneroof.'
                  : failedAt !== null
                    ? 'One step needs attention. Fix it, then try again from there.'
                    : 'oneroof will do these, in order:'}
            </span>
          </div>
          <button
            className="put-close"
            onClick={close}
            disabled={running}
            aria-label="Close checklist"
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path
                d="M2.5 2.5l7 7m0-7-7 7"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </header>

        <ol className="put-steps">
          {rows.map((r) => (
            <StepRow key={r.key} row={r} />
          ))}
        </ol>

        {finished && (links.website || links.backend || links.repo) && (
          <div className="put-links">
            {links.website && (
              <a href={links.website} target="_blank" rel="noreferrer">
                Open your website
              </a>
            )}
            {links.backend && (
              <a href={links.backend} target="_blank" rel="noreferrer">
                Open your backend
              </a>
            )}
            {!hosts && links.repo && (
              <a href={links.repo} target="_blank" rel="noreferrer">
                Open on GitHub
              </a>
            )}
          </div>
        )}

        {!running && !finished && (
          <div className="put-foot">
            {failedAt === null ? (
              <>
                <input
                  className="put-message"
                  placeholder="What changed? (optional)"
                  value={message}
                  maxLength={200}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && go()}
                />
                <button className="btn btn--primary" onClick={() => go()}>
                  Start
                </button>
              </>
            ) : (
              <>
                <button className="btn btn--ghost" onClick={close}>
                  Later
                </button>
                <button className="btn btn--primary" onClick={() => go(failedAt)}>
                  Try again
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function StepRow({ row }: { row: Row }): React.JSX.Element {
  // While running, show what the block itself says (e.g. "Approve on Render…")
  const run = useRun(row.blockId)
  const live = row.status === 'running' && run?.status === 'running' ? run.message : undefined
  const waitingOnRender = row.key === 'backend' && live?.startsWith('Approve')
  return (
    <li className={`put-step is-${row.status}`}>
      <span className="put-mark" aria-hidden="true">
        {row.status === 'done' && (
          <svg width="12" height="12" viewBox="0 0 14 14">
            <path
              d="m3 7.4 2.6 2.6L11 4.4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
        {row.status === 'error' && '!'}
      </span>
      <span className="put-step-text">
        <span>{row.label}</span>
        {(live ?? row.detail) && <small>{live ?? row.detail}</small>}
        {waitingOnRender && (
          <button className="btn-link" onClick={() => cancelWaiting(row.blockId)}>
            Stop waiting
          </button>
        )}
      </span>
    </li>
  )
}
