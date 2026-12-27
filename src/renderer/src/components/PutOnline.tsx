import { useEffect, useMemo, useState } from 'react'
import type { Edge, Node } from '@xyflow/react'
import { cancelWaiting, cleanError } from '../commands'
import { useRun } from '../stores/runs'
import { findChain, isOnline, liveLinks, planSteps, type Step } from '../setup/putOnline'
import { focusBlock, fitAll } from '../setup/camera'

// The one button: saves your code and does every step needed to have it
// online, in order, as a checklist you can watch. Running it again later only
// does what changed (usually: save, and the services rebuild by themselves).

type Status = 'waiting' | 'running' | 'done' | 'skipped' | 'error'
type Row = { key: string; label: string; blockId: string; status: Status; detail?: string }

export default function PutOnline({
  nodes,
  edges,
  openSignal
}: {
  nodes: Node[]
  edges: Edge[]
  openSignal: number // bump to open the checklist (after setup)
}): React.JSX.Element | null {
  const graph = useMemo(() => ({ nodes, edges }), [nodes, edges])
  const chain = useMemo(() => findChain(undefined, graph), [graph])
  const online = useMemo(() => isOnline(undefined, graph), [graph])

  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<Row[]>([])
  const [steps, setSteps] = useState<Step[]>([])
  const [running, setRunning] = useState(false)
  const [failedAt, setFailedAt] = useState<number | null>(null)
  const [finished, setFinished] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (openSignal > 0) setTimeout(() => setOpen(true), 0)
  }, [openSignal])

  // Keep the list in step with the canvas while nothing is running
  useEffect(() => {
    if (running || finished || failedAt !== null) return
    const next = chain ? planSteps(chain.code.id, graph) : []
    setTimeout(() => {
      setSteps(next)
      setRows(
        next.map((s) => ({ key: s.key, label: s.label, blockId: s.blockId, status: 'waiting' }))
      )
    }, 0)
  }, [chain, graph, running, finished, failedAt])

  if (!chain) return null

  const patch = (i: number, p: Partial<Row>): void =>
    setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...p } : r)))

  async function go(from = 0): Promise<void> {
    // Fresh plan on a new run; resume the same plan on Try again
    let plan = steps
    if (from === 0) {
      plan = planSteps(chain!.code.id)
      setSteps(plan)
      setRows(
        plan.map((s) => ({ key: s.key, label: s.label, blockId: s.blockId, status: 'waiting' }))
      )
    }
    setOpen(true)
    setRunning(true)
    setFinished(false)
    setFailedAt(null)
    const note = message.trim()
    for (let i = from; i < plan.length; i++) {
      const s = plan[i]
      patch(i, { status: 'running', detail: undefined })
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
        setFailedAt(i)
        setRunning(false)
        return
      }
    }
    setMessage('')
    setRunning(false)
    setFinished(true)
    fitAll()
  }

  function reset(): void {
    setFinished(false)
    setFailedAt(null)
    setOpen(false)
  }

  const links = finished ? liveLinks(chain.code.id) : {}
  // Nothing to host (only GitHub): it's simply a save
  const hosts = !!(chain.vercel || chain.render)
  const label = !hosts ? 'Save to GitHub' : online ? 'Save and update' : 'Put it online'

  return (
    <div className={`put-online${open ? ' is-open' : ''}`}>
      {open && (
        <div className="put-card" role="region" aria-label="Put it online">
          <header className="put-head">
            <div>
              <strong>{finished ? (hosts ? 'You’re online' : 'Saved to GitHub') : label}</strong>
              <span>
                {finished
                  ? hosts
                    ? 'Everything is done. Changes you save later go live the same way.'
                    : 'Your code is safe on GitHub. Press Save to GitHub again after changes.'
                  : running
                    ? 'Working through the list. You can keep using oneroof.'
                    : failedAt !== null
                      ? 'One step needs attention. Fix it, then try again from there.'
                      : 'oneroof will do these, in order:'}
              </span>
            </div>
            <button
              className="put-close"
              onClick={reset}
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

          {finished && (links.website || links.backend || (!hosts && links.repo)) && (
            <div className="put-links">
              {!hosts && links.repo && (
                <a href={links.repo} target="_blank" rel="noreferrer">
                  Open on GitHub
                </a>
              )}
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
                  <button className="btn btn--ghost" onClick={reset}>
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
      )}

      {!open && (
        <button className="btn btn--primary put-button" onClick={() => setOpen(true)}>
          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M8 13V4m0 0L4.5 7.5M8 4l3.5 3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {label}
        </button>
      )}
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
