import { useEffect, useLayoutEffect, useRef, useState } from 'react'

// A project's live preview, inside the quick tab at its usual size. oneroof
// draws the project's page over the area marked here (a locked-down view of
// its own), and this shows what's happening until the page is live.

type State = NonNullable<Awaited<ReturnType<typeof window.oneroof.preview.get>>>

const LABEL: Record<string, string> = {
  idle: 'Getting ready',
  'needs-node': 'Needs Node.js',
  'installing-node': 'Installing Node.js',
  installing: 'Installing packages',
  starting: 'Starting',
  running: 'Live',
  error: 'Didn’t start',
  stopped: 'Stopped'
}

// Desktop view lays the page out at a common laptop width, then shrinks it to fit
const DESKTOP_WIDTH = 1366

export default function PreviewPane({
  shown,
  desktop,
  onDevice,
  onBack
}: {
  shown: number // goes up each time the quick tab opens, to put the page back
  desktop: boolean // computer view (laptop-shaped panel) or phone view
  onDevice: () => void // switch between them (the panel changes shape)
  onBack: () => void
}): React.JSX.Element {
  const [s, setS] = useState<State | null>(null)
  const [keep, setKeep] = useState(false)
  const [showLog, setShowLog] = useState(false)
  const area = useRef<HTMLDivElement>(null)

  useEffect(() => {
    window.oneroof.preview.get().then(setS)
    const offState = window.oneroof.preview.onState(setS)
    const offKeep = window.oneroof.quick.onKeepOpen(setKeep)
    return () => {
      offState()
      offKeep()
    }
  }, [])

  const live = s?.status === 'running' && !!s.url

  // Tell oneroof where the page goes, and how much to shrink it for Desktop
  useLayoutEffect(() => {
    const el = area.current
    // Off while the panel opens or changes shape; back once it has settled
    window.oneroof.preview.setRect(null)
    if (!el || !live) return
    let settled = false
    const send = (): void => {
      if (!settled) return
      const r = el.getBoundingClientRect()
      // Phone: the page at its real size. Desktop: laid out laptop-wide, shrunk to fit.
      window.oneroof.preview.setZoom(desktop ? r.width / DESKTOP_WIDTH : 1)
      window.oneroof.preview.setPhone(!desktop)
      window.oneroof.preview.setRect({ x: r.left, y: r.top, width: r.width, height: r.height })
    }
    // Wait for the panel to finish growing (or sliding in), so the page lands with it
    const t = setTimeout(() => {
      settled = true
      send()
    }, 340)
    const ro = new ResizeObserver(send)
    ro.observe(el)
    return () => {
      clearTimeout(t)
      ro.disconnect()
    }
  }, [live, desktop, shown])

  // Leaving the preview: take the page away (the project keeps running)
  useEffect(() => () => window.oneroof.preview.setRect(null), [])

  const act = (type: string): void => window.oneroof.preview.action({ type })
  const busy = !!s && ['idle', 'installing-node', 'installing', 'starting'].includes(s.status)

  return (
    <div className="qpv">
      <header className="qpv-bar">
        <button className="qpv-icon" onClick={onBack} aria-label="Back to projects" title="Back">
          <Icon d="M8.5 3 4.5 7l4 4" />
        </button>
        <span className="qpv-title" title={s?.url ?? undefined}>
          <strong>{s?.name ?? 'Preview'}</strong>
          <span className={`qpv-status is-${s?.status ?? 'idle'}`}>
            <i />
            {live
              ? s!.url!.replace(/^https?:\/\//, '').replace(/\/$/, '')
              : LABEL[s?.status ?? 'idle']}
          </span>
        </span>
        {live && (
          <>
            <button
              className="qpv-icon"
              onClick={() => act('reload')}
              aria-label="Reload"
              title="Reload"
            >
              <Icon d="M11.5 7a4.5 4.5 0 1 1-1.3-3.2M11.5 2.5v2.8H8.7" />
            </button>
            <button
              className="qpv-icon"
              onClick={onDevice}
              aria-pressed={desktop}
              aria-label={desktop ? 'Show the phone layout' : 'Show the desktop layout'}
              title={desktop ? 'Phone layout' : 'Desktop layout'}
            >
              {desktop ? (
                <Icon d="M5 1.8h4a.8.8 0 0 1 .8.8v8.8a.8.8 0 0 1-.8.8H5a.8.8 0 0 1-.8-.8V2.6a.8.8 0 0 1 .8-.8ZM6.3 10.2h1.4" />
              ) : (
                <Icon d="M2 3h10v6.5H2zM5 12h4M7 9.5V12" />
              )}
            </button>
            <button
              className="qpv-icon"
              onClick={() => act('open-external')}
              aria-label="Open in your browser"
              title="Open in your browser"
            >
              <Icon d="M8 2.5h3.5V6M11.5 2.5 6.5 7.5M10 8.5v3H2.5V4h3" />
            </button>
          </>
        )}
        <button
          className="qpv-icon"
          onClick={() => window.oneroof.quick.keepOpen(!keep)}
          aria-pressed={keep}
          aria-label={keep ? 'Stop keeping the preview open' : 'Keep open while you use other apps'}
          title={keep ? 'Staying open' : 'Keep open while you use other apps'}
        >
          <Icon d="M7 12.5V8.6M4.3 8.6h5.4L8.8 6V2.3H5.2V6Z" />
        </button>
        {s && (live || busy) && (
          <button
            className="qpv-icon"
            onClick={() => act('stop')}
            aria-label="Stop the project"
            title="Stop the project"
          >
            <Icon d="M4 4h6v6H4z" />
          </button>
        )}
      </header>

      <div className={`qpv-area${live ? ' is-live' : ''}`} ref={area}>
        {!live && (
          <div className="qpv-body">
            {!s && <p className="qpv-muted">Pick a project to preview.</p>}
            {s && busy && (
              <div className="qpv-wait">
                <span className="qpv-spin" aria-hidden="true" />
                <p>{s.note ?? 'Getting ready…'}</p>
              </div>
            )}
            {s?.status === 'needs-node' && (
              <div className="qpv-card">
                <h2>This project needs Node.js</h2>
                <p>
                  {s.error?.startsWith('Couldn')
                    ? s.error
                    : 'oneroof can install it just for itself: the official Node.js from nodejs.org, checked and kept in oneroof’s own folder. No admin prompt, nothing else changes. About 30 MB.'}
                </p>
                <button className="btn btn--primary" onClick={() => act('install-node')}>
                  Install Node.js for oneroof
                </button>
              </div>
            )}
            {(s?.status === 'error' || s?.status === 'stopped') && (
              <div className="qpv-card">
                <h2>
                  {s.status === 'error' ? 'The project didn’t start' : 'The project is stopped'}
                </h2>
                {s.error && <p>{s.error}</p>}
                <button className="btn btn--primary" onClick={() => act('restart')}>
                  {s.status === 'error' ? 'Try again' : 'Start it'}
                </button>
              </div>
            )}
            {s && s.log.length > 0 && (
              <div className="qpv-log-wrap">
                <button className="btn-link" onClick={() => setShowLog(!showLog)}>
                  {showLog ? 'Hide the output' : 'Show the output'}
                </button>
                {showLog && <pre className="qpv-log">{s.log.slice(-60).join('\n')}</pre>}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function Icon({ d }: { d: string }): React.JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <path
        d={d}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
