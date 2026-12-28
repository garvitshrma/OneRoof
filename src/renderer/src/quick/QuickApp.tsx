import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import Logo from '../components/Logo'
import { BlockIcon } from '../nodes/icons'

type QState = NonNullable<Awaited<ReturnType<typeof window.oneroof.quick.getState>>>
type Project = QState['projects'][number]
type Ai = NonNullable<QState['ai']>

// What's actually happening online, checked while the tab is open
type Live = {
  website?: { state: string; at: number; error?: string }
  backend?: { state: string; at: number }
}

const STATUS: Record<Project['status'], string> = {
  online: 'Online',
  offline: 'Not online yet',
  github: 'On GitHub only',
  busy: 'Working…'
}

const greeting = (): string => {
  const h = new Date().getHours()
  return h < 5 ? 'Still up' : h < 12 ? 'Morning' : h < 17 ? 'Afternoon' : 'Evening'
}

const ago = (t: number): string => {
  const m = Math.round((Date.now() - t) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`
}

const keyOf = (p: Project): string => `${p.canvasId}:${p.codeId}`
const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const clean = (err: unknown): string =>
  err instanceof Error
    ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : 'Something went wrong'

// The quick tab: every project with its live status and actions, and the AI.
// Work happens in the main window (same commands as the canvas); this panel
// asks and shows.
export default function QuickApp(): React.JSX.Element {
  const [state, setState] = useState<QState | null>(null)
  const [shortcut, setShortcut] = useState('')
  const [name, setName] = useState<string | null>(null)
  const [hello, setHello] = useState(greeting)
  const [ask, setAsk] = useState('')
  const [hasAiKey, setHasAiKey] = useState(true)
  const [live, setLive] = useState<Record<string, Live>>({})
  const [openRow, setOpenRow] = useState<string | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const askBox = useRef<HTMLInputElement>(null)
  const visible = useRef(false)
  const byHover = useRef(false)
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const projectsRef = useRef<Project[]>([])

  // Check each project's latest website and backend deploy
  const checkLive = useCallback(async () => {
    const next: Record<string, Live> = {}
    await Promise.all(
      projectsRef.current.map(async (p) => {
        const l: Live = {}
        if (p.vercelProjectId) {
          const d = await window.oneroof.vercel
            .latestDeployment(p.vercelProjectId)
            .catch(() => null)
          if (d) {
            const lastLog = d.logs.filter((x) => x.trim()).slice(-1)[0]
            l.website = {
              state: d.state,
              at: d.createdAt,
              error: d.state === 'ERROR' ? lastLog : undefined
            }
          }
        }
        if (p.renderServiceId) {
          const d = await window.oneroof.render.latestDeploy(p.renderServiceId).catch(() => null)
          if (d) l.backend = { state: d.status, at: d.createdAt }
        }
        next[keyOf(p)] = l
      })
    )
    setLive(next)
  }, [])

  useEffect(() => {
    window.oneroof.quick.getState().then((s) => {
      setState(s)
      projectsRef.current = s?.projects ?? []
    })
    window.oneroof.quick.getSettings().then((s) => setShortcut(s.label))
    window.oneroof.github
      .getUser()
      .then((u) => setName(u?.name?.split(' ')[0] ?? u?.login ?? null))
      .catch(() => {})
    const offState = window.oneroof.quick.onState((s) => {
      setState(s)
      projectsRef.current = s.projects
    })
    const offShown = window.oneroof.quick.onShown(({ via }) => {
      visible.current = true
      byHover.current = via === 'hover'
      setHello(greeting())
      const el = card.current
      if (el) {
        el.style.opacity = '1'
        if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
          el.animate(
            [
              { opacity: 0, transform: 'translateY(-14px) scale(0.96)' },
              { opacity: 1, transform: 'translateY(0) scale(1)' }
            ],
            { duration: 220, easing: 'cubic-bezier(0.2, 0.9, 0.25, 1.12)' }
          )
      }
      window.oneroof.quick.getSettings().then((s) => setShortcut(s.label))
      window.oneroof.ai
        .getSettings()
        .then((s) => setHasAiKey(s.hasKey))
        .catch(() => {})
      void checkLive()
      setTimeout(() => askBox.current?.focus(), 20)
    })
    const offHidden = window.oneroof.quick.onHidden(() => {
      visible.current = false
      clearTimeout(leaveTimer.current)
      if (card.current) card.current.style.opacity = '0'
    })
    // Keep the status fresh while the tab is open
    const poll = setInterval(() => {
      if (visible.current) void checkLive()
    }, 15000)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') window.oneroof.quick.hide()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      offState()
      offShown()
      offHidden()
      clearInterval(poll)
      window.removeEventListener('keydown', onKey)
    }
  }, [checkLive])

  useLayoutEffect(() => {
    if (card.current) card.current.style.opacity = '0'
  }, [])

  // The window is exactly as tall as the card (plus room for its shadow)
  useLayoutEffect(() => {
    const el = card.current
    if (!el) return
    const fit = (): void => window.oneroof.quick.resize(el.offsetHeight + 28)
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const projects = state?.projects ?? []
  const ai = state?.ai
  const anyBusy = projects.some((p) => p.status === 'busy')
  const onlineCount = projects.filter((p) => p.status === 'online').length

  function sendAsk(): void {
    const text = ask.trim()
    if (!text || ai?.thinking) return
    window.oneroof.quick.toMain({ type: 'ask', text, canvasId: ai?.canvasId })
    setAsk('')
  }

  return (
    <div className="quick-wrap">
      <div
        className="quick"
        ref={card}
        onPointerDown={() => (byHover.current = false)}
        onMouseEnter={() => clearTimeout(leaveTimer.current)}
        onMouseLeave={() => {
          if (!byHover.current) return
          leaveTimer.current = setTimeout(() => window.oneroof.quick.hide(), 400)
        }}
      >
        <header className="quick-top">
          <button
            className="quick-icon"
            onClick={() => window.oneroof.quick.openMain()}
            title="Open oneroof"
            aria-label="Open oneroof"
          >
            <Logo size={22} />
          </button>
          {shortcut && <kbd className="quick-kbd">{shortcut}</kbd>}
        </header>

        <div className="quick-hello">
          <h1>
            {hello}
            {name ? `, ${name}` : ''}.
          </h1>
          <p>
            {projects.length === 0
              ? 'Nothing here yet'
              : `${projects.length} project${projects.length === 1 ? '' : 's'} · ${onlineCount} online`}
          </p>
        </div>

        {projects.length > 0 && !hasAiKey && (
          <button
            className="quick-ask quick-ask--setup"
            onClick={() => window.oneroof.quick.toMain({ type: 'open-ai' })}
          >
            <svg
              className="quick-ask-icon"
              width="15"
              height="15"
              viewBox="0 0 16 16"
              aria-hidden="true"
            >
              <path
                d="M8 1.5l1.4 3.6 3.6 1.4-3.6 1.4L8 11.5 6.6 7.9 3 6.5l3.6-1.4L8 1.5ZM12.5 10.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6.6-1.4Z"
                fill="currentColor"
              />
            </svg>
            <span>Add an AI key to ask questions</span>
            <span className="quick-ask-hint">Free with Groq</span>
          </button>
        )}
        {projects.length > 0 && hasAiKey && (
          <div className="quick-ask">
            <svg
              className="quick-ask-icon"
              width="15"
              height="15"
              viewBox="0 0 16 16"
              aria-hidden="true"
            >
              <path
                d="M8 1.5l1.4 3.6 3.6 1.4-3.6 1.4L8 11.5 6.6 7.9 3 6.5l3.6-1.4L8 1.5ZM12.5 10.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6.6-1.4Z"
                fill="currentColor"
              />
            </svg>
            <input
              ref={askBox}
              placeholder={ai ? `Ask the AI about ${ai.project}…` : 'Ask the AI…'}
              value={ask}
              maxLength={1000}
              onChange={(e) => setAsk(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && sendAsk()}
            />
            {ask.trim() && (
              <button className="quick-send" onClick={sendAsk} aria-label="Send">
                <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true">
                  <path
                    d="M7 12V2m0 0L3 6m4-4 4 4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            )}
          </div>
        )}
        {ai && (ai.thinking || ai.reply) && <AiCard ai={ai} />}

        {projects.length === 0 ? (
          <div className="quick-empty">
            <p>Put a folder online once in oneroof and it shows up here.</p>
          </div>
        ) : (
          <ul className="quick-list">
            {projects.map((p) => (
              <ProjectRow
                key={keyOf(p)}
                p={p}
                live={live[keyOf(p)]}
                disabled={anyBusy}
                open={openRow === keyOf(p)}
                onToggle={() => setOpenRow(openRow === keyOf(p) ? null : keyOf(p))}
                onChecked={() => void checkLive()}
              />
            ))}
          </ul>
        )}

        <footer className="quick-bottom">
          <button className="quick-pill" onClick={() => window.oneroof.quick.openMain()}>
            Open oneroof
          </button>
          <button className="quick-quit" onClick={() => window.oneroof.quick.quit()}>
            Quit
          </button>
        </footer>
      </div>
    </div>
  )
}

function AiCard({ ai }: { ai: Ai }): React.JSX.Element {
  const r = ai.reply
  const plan = r?.plan
  const needsYou = plan && !plan.approved && (plan.state === 'proposed' || plan.state === 'waiting')
  return (
    <div className={`quick-ai${r?.error ? ' is-error' : ''}`}>
      {ai.question && <p className="quick-ai-q">{ai.question}</p>}
      {ai.thinking && !r && (
        <p className="quick-ai-thinking">
          Thinking<span>.</span>
          <span>.</span>
          <span>.</span>
        </p>
      )}
      {r && <p className="quick-ai-a">{r.text}</p>}
      {plan && (
        <ol className="quick-ai-steps">
          {plan.steps.map((s, i) => (
            <li key={i} className={`is-${s.status}`}>
              <span className="quick-ai-dot" aria-hidden="true" />
              <span>
                {s.label}
                {s.error && <small>{s.error}</small>}
              </span>
            </li>
          ))}
        </ol>
      )}
      {needsYou && r && (
        <div className="quick-ai-actions">
          <button
            className="quick-ghost"
            onClick={() =>
              window.oneroof.quick.toMain({ type: 'ai-decide', itemId: r.itemId, approve: false })
            }
          >
            Not now
          </button>
          <button
            className="btn btn--primary quick-go"
            onClick={() =>
              window.oneroof.quick.toMain({ type: 'ai-decide', itemId: r.itemId, approve: true })
            }
          >
            Approve
          </button>
        </div>
      )}
    </div>
  )
}

function liveLine(p: Project, l: Live | undefined): { text: string; tone: string } | null {
  const w = l?.website
  const b = l?.backend
  if (w?.state === 'ERROR') return { text: 'Website build failed', tone: 'error' }
  if (b && /failed/.test(b.state)) return { text: 'Backend deploy failed', tone: 'error' }
  if (w && ['QUEUED', 'INITIALIZING', 'BUILDING'].includes(w.state))
    return { text: 'Website is building…', tone: 'busy' }
  if (b && /in_progress|created/.test(b.state))
    return { text: 'Backend is deploying…', tone: 'busy' }
  if (w?.state === 'READY') return { text: `Live · updated ${ago(w.at)}`, tone: 'ok' }
  if (b?.state === 'live') return { text: `Backend live · updated ${ago(b.at)}`, tone: 'ok' }
  return p.status === 'online' ? { text: 'Online', tone: 'ok' } : null
}

function ProjectRow({
  p,
  live,
  disabled,
  open,
  onToggle,
  onChecked
}: {
  p: Project
  live: Live | undefined
  disabled: boolean
  open: boolean
  onToggle: () => void
  onChecked: () => void
}): React.JSX.Element {
  const pr = p.progress
  const running = p.status === 'busy' && pr?.state === 'running'
  const line = liveLine(p, live)
  const failed = line?.tone === 'error'

  return (
    <li className={`quick-row-wrap${open ? ' is-open' : ''}`}>
      <div className={`quick-row quick-row--${p.status}${failed ? ' quick-row--failed' : ''}`}>
        <BlockIcon type="code" size={32} />
        <div className="quick-row-text">
          <strong>{p.title}</strong>
          {running ? (
            <span className="quick-live">
              Step {pr.index + 1} of {pr.total}: {pr.live ?? pr.step}
            </span>
          ) : pr?.state === 'error' ? (
            <span className="quick-error">{pr.error ?? 'A step failed'}</span>
          ) : pr?.state === 'done' ? (
            <span className="quick-done">All done</span>
          ) : line ? (
            <span className={`quick-tone quick-tone--${line.tone}`}>{line.text}</span>
          ) : (
            <span className="quick-status">{STATUS[p.status]}</span>
          )}
          {running && (
            <span className="quick-bar" aria-hidden="true">
              <i style={{ width: `${((pr.index + 0.5) / pr.total) * 100}%` }} />
            </span>
          )}
        </div>
        {running ? (
          <span className="quick-spin" aria-label="Working" />
        ) : (
          <button
            className="btn btn--primary quick-go"
            disabled={disabled}
            onClick={() => window.oneroof.quick.put({ codeId: p.codeId, canvasId: p.canvasId })}
          >
            {p.label}
          </button>
        )}
        <button
          className="quick-more"
          aria-expanded={open}
          aria-label={`More for ${p.title}`}
          onClick={onToggle}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <circle cx="3" cy="7" r="1.3" fill="currentColor" />
            <circle cx="7" cy="7" r="1.3" fill="currentColor" />
            <circle cx="11" cy="7" r="1.3" fill="currentColor" />
          </svg>
        </button>
      </div>
      {open && (
        <RowDetails p={p} live={live} disabled={disabled || running} onChecked={onChecked} />
      )}
    </li>
  )
}

type Busy = 'note' | 'web-back' | 'api-back' | 'key' | null

function RowDetails({
  p,
  live,
  disabled,
  onChecked
}: {
  p: Project
  live: Live | undefined
  disabled: boolean
  onChecked: () => void
}): React.JSX.Element {
  const [note, setNote] = useState('')
  const [confirm, setConfirm] = useState<'web' | 'api' | null>(null)
  const [keyOpen, setKeyOpen] = useState(false)
  const [keyName, setKeyName] = useState('')
  const [keyValue, setKeyValue] = useState('')
  const [busy, setBusy] = useState<Busy>(null)
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null)
  const w = live?.website
  const b = live?.backend

  const focus = (blockId?: string): void =>
    window.oneroof.quick.toMain({ type: 'focus', canvasId: p.canvasId, blockId })

  async function rollback(which: 'web' | 'api'): Promise<void> {
    setBusy(which === 'web' ? 'web-back' : 'api-back')
    setMsg(null)
    try {
      const r =
        which === 'web'
          ? await window.oneroof.vercel.rollback(p.vercelProjectId!)
          : await window.oneroof.render.rollback(p.renderServiceId!)
      setMsg({
        text: `The version from ${ago(r.createdAt)}${r.commitMessage ? ` ("${r.commitMessage}")` : ''} is going live. Your next save puts the newest back.`
      })
      onChecked()
    } catch (err) {
      setMsg({ text: clean(err), error: true })
    } finally {
      setBusy(null)
      setConfirm(null)
    }
  }

  async function saveKey(): Promise<void> {
    const k = keyName.trim()
    if (!KEY_NAME.test(k)) {
      setMsg({ text: 'Key names use letters, numbers and _ only, like STRIPE_KEY', error: true })
      return
    }
    if (!p.folderPath) return
    setBusy('key')
    setMsg(null)
    try {
      // Straight from this panel to your .env: the value never visits the canvas
      await window.oneroof.secrets.set(p.folderPath, k, keyValue)
      setKeyName('')
      setKeyValue('')
      setKeyOpen(false)
      if (p.hasSecrets && p.status !== 'github') {
        window.oneroof.quick.put({ codeId: p.codeId, canvasId: p.canvasId })
        setMsg({ text: `${k} saved. Sending it online and updating the app…` })
      } else {
        setMsg({
          text: `${k} saved to your .env. Add a Secrets block in oneroof to send it online.`
        })
      }
    } catch (err) {
      setMsg({ text: clean(err), error: true })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="quick-details">
      {(w || b) && (
        <div className="quick-health">
          {w && (
            <div
              className={`quick-health-row is-${w.state === 'ERROR' ? 'error' : w.state === 'READY' ? 'ok' : 'busy'}`}
            >
              <span>Website</span>
              <span>
                {w.state === 'READY' ? 'Live' : w.state === 'ERROR' ? 'Build failed' : 'Building'} ·{' '}
                {ago(w.at)}
              </span>
            </div>
          )}
          {w?.error && <p className="quick-log">{w.error}</p>}
          {b && (
            <div
              className={`quick-health-row is-${/failed/.test(b.state) ? 'error' : b.state === 'live' ? 'ok' : 'busy'}`}
            >
              <span>Backend</span>
              <span>
                {b.state === 'live'
                  ? 'Live'
                  : /failed/.test(b.state)
                    ? 'Deploy failed'
                    : b.state.replace(/_/g, ' ')}{' '}
                · {ago(b.at)}
              </span>
            </div>
          )}
          {(w?.state === 'ERROR' || (b && /failed/.test(b.state))) && (
            <button
              className="quick-ghost quick-fix"
              onClick={() => focus(w?.state === 'ERROR' ? p.websiteBlockId : p.backendBlockId)}
            >
              Open the error in oneroof
            </button>
          )}
        </div>
      )}

      <div className="quick-note">
        <input
          placeholder="Save with a note: what changed?"
          value={note}
          maxLength={200}
          disabled={disabled}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && note.trim() && !disabled) {
              window.oneroof.quick.put({
                codeId: p.codeId,
                canvasId: p.canvasId,
                message: note.trim()
              })
              setNote('')
            }
          }}
        />
      </div>

      <div className="quick-actions">
        <button className="quick-ghost" onClick={() => focus()}>
          Open in oneroof
        </button>
        {p.vercelProjectId && (
          <button
            className="quick-ghost"
            disabled={disabled || !!busy}
            onClick={() => setConfirm('web')}
          >
            Roll back website
          </button>
        )}
        {p.renderServiceId && (
          <button
            className="quick-ghost"
            disabled={disabled || !!busy}
            onClick={() => setConfirm('api')}
          >
            Roll back backend
          </button>
        )}
        {p.folderPath && (
          <button className="quick-ghost" disabled={!!busy} onClick={() => setKeyOpen(!keyOpen)}>
            {keyOpen ? 'Cancel key' : 'Add or change a key'}
          </button>
        )}
      </div>

      {confirm && (
        <div className="quick-confirm">
          <p>
            Put the previous working version of the {confirm === 'web' ? 'website' : 'backend'} back
            online?
          </p>
          <div>
            <button className="quick-ghost" onClick={() => setConfirm(null)}>
              Cancel
            </button>
            <button
              className="btn btn--primary quick-go"
              disabled={!!busy}
              onClick={() => void rollback(confirm)}
            >
              {busy ? 'Rolling back…' : 'Roll back'}
            </button>
          </div>
        </div>
      )}

      {keyOpen && (
        <div className="quick-key">
          <input
            placeholder="KEY_NAME"
            value={keyName}
            maxLength={100}
            spellCheck={false}
            onChange={(e) => setKeyName(e.target.value.toUpperCase().replace(/\s+/g, '_'))}
          />
          <input
            type="password"
            placeholder="value"
            value={keyValue}
            onChange={(e) => setKeyValue(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && keyName.trim() && void saveKey()}
          />
          <button
            className="btn btn--primary quick-go"
            disabled={!keyName.trim() || busy === 'key'}
            onClick={() => void saveKey()}
          >
            {busy === 'key' ? 'Saving…' : 'Save'}
          </button>
        </div>
      )}

      {msg && <p className={`quick-msg${msg.error ? ' is-error' : ''}`}>{msg.text}</p>}
    </div>
  )
}
