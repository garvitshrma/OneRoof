import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Logo from '../components/Logo'
import { BlockIcon } from '../nodes/icons'

type QState = NonNullable<Awaited<ReturnType<typeof window.oneroof.quick.getState>>>
type Project = QState['projects'][number]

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

// The quick tab: every project, one button each. The work happens in the main
// window (same checklist as the canvas); this panel only asks and shows.
export default function QuickApp(): React.JSX.Element {
  const [state, setState] = useState<QState | null>(null)
  const [shortcut, setShortcut] = useState('')
  const [name, setName] = useState<string | null>(null)
  const [hello, setHello] = useState(greeting)
  const [message, setMessage] = useState('')
  const card = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  // Opened by hover and never clicked into: leaving with the mouse closes it
  const byHover = useRef(false)
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    window.oneroof.quick.getState().then(setState)
    window.oneroof.quick.getSettings().then((s) => setShortcut(s.label))
    window.oneroof.github
      .getUser()
      .then((u) => setName(u?.name?.split(' ')[0] ?? u?.login ?? null))
      .catch(() => {})
    const offState = window.oneroof.quick.onState(setState)
    const offShown = window.oneroof.quick.onShown(({ via }) => {
      byHover.current = via === 'hover'
      setHello(greeting())
      // Drop in from the top and settle, like a sheet being pulled down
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
      setTimeout(() => input.current?.focus(), 20)
    })
    // Hidden: go invisible now, so the next open starts clean (no flash)
    const offHidden = window.oneroof.quick.onHidden(() => {
      clearTimeout(leaveTimer.current)
      if (card.current) card.current.style.opacity = '0'
    })
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') window.oneroof.quick.hide()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      offState()
      offShown()
      offHidden()
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  // Start invisible; the first open animates in like every other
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
  const anyBusy = projects.some((p) => p.status === 'busy')
  const onlineCount = projects.filter((p) => p.status === 'online').length

  function put(p: Project): void {
    window.oneroof.quick.put({ codeId: p.codeId, message: message.trim() || undefined })
    setMessage('')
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

        {projects.length === 0 ? (
          <div className="quick-empty">
            <p>Put a folder online once in oneroof and it shows up here.</p>
          </div>
        ) : (
          <>
            <input
              ref={input}
              className="quick-message"
              placeholder="What changed? (optional)"
              value={message}
              maxLength={200}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && projects.length === 1 && !anyBusy) put(projects[0])
              }}
            />
            <ul className="quick-list">
              {projects.map((p) => (
                <ProjectRow key={p.codeId} p={p} disabled={anyBusy} onPut={() => put(p)} />
              ))}
            </ul>
          </>
        )}

        <footer className="quick-bottom">
          <button className="quick-pill" onClick={() => window.oneroof.quick.openMain()}>
            Open oneroof
          </button>
        </footer>
      </div>
    </div>
  )
}

function ProjectRow({
  p,
  disabled,
  onPut
}: {
  p: Project
  disabled: boolean
  onPut: () => void
}): React.JSX.Element {
  const pr = p.progress
  const running = p.status === 'busy' && pr?.state === 'running'
  return (
    <li className={`quick-row quick-row--${p.status}`}>
      <BlockIcon type="code" size={32} />
      <div className="quick-row-text">
        <strong>{p.title}</strong>
        {running ? (
          <span className="quick-live">
            Step {pr.index + 1} of {pr.total}: {pr.live ?? pr.step}
          </span>
        ) : pr?.state === 'error' ? (
          <span className="quick-error">
            {pr.error ?? 'A step failed'}. Open oneroof to fix it.
          </span>
        ) : pr?.state === 'done' ? (
          <span className="quick-done">All done</span>
        ) : (
          <span className="quick-status">{STATUS[p.status]}</span>
        )}
        {running && (
          <span className="quick-bar" aria-hidden="true">
            <i style={{ width: `${((pr.index + 0.5) / pr.total) * 100}%` }} />
          </span>
        )}
      </div>
      {p.website && !running && (
        <a
          className="quick-link"
          href={p.website}
          target="_blank"
          rel="noreferrer"
          title="Open website"
          aria-label={`Open ${p.title} website`}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <path
              d="M5.5 3H3v8h8V8.5M8 2.5h3.5V6M11.5 2.5 6.5 7.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </a>
      )}
      {running ? (
        <span className="quick-spin" aria-label="Working" />
      ) : (
        <button className="btn btn--primary quick-go" disabled={disabled} onClick={onPut}>
          {p.label}
        </button>
      )}
    </li>
  )
}
