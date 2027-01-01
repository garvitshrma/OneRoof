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

  // Point and change: draw around part of the site, say what should change
  const [pointing, setPointing] = useState(false)
  const [pointNote, setPointNote] = useState<string | null>(null)
  const [canUndo, setCanUndo] = useState(false)
  // Who makes the change: oneroof's AI (quick) or Claude (bigger changes)
  const [withAi, setWithAi] = useState<'oneroof' | 'claude'>('oneroof')
  useEffect(() => {
    window.oneroof.preview
      .pointWith()
      .then(setWithAi)
      .catch(() => {})
  }, [])
  const switchAi = (): void => {
    const next = withAi === 'claude' ? 'oneroof' : 'claude'
    setWithAi(next)
    void window.oneroof.preview.pointWith(next)
  }
  async function point(): Promise<void> {
    if (pointing) {
      window.oneroof.preview.cancelPoint()
      return
    }
    setPointing(true)
    setPointNote(null)
    setCanUndo(false)
    try {
      showResult(await window.oneroof.preview.point())
    } catch {
      setPointNote("Couldn't start drawing. Reload the preview and try again.")
    } finally {
      setPointing(false)
    }
  }
  type Result = Awaited<ReturnType<typeof window.oneroof.preview.point>>
  function showResult(r: Result): void {
    if (r?.ok && r.files.length) {
      setPointNote(`${r.summary} (${r.files.join(', ')})`)
      setCanUndo(true)
    } else if (r?.ok) setPointNote(r.summary)
    else if (r) setPointNote(r.error)
  }

  // Hold Ctrl+Alt: record the voice while drawing; letting go sends it
  const recorder = useRef<MediaRecorder | null>(null)
  const [listening, setListening] = useState(false)
  useEffect(() => {
    const stopHold = window.oneroof.preview.onHold(async (on) => {
      if (on) {
        setPointing(true)
        setPointNote(null)
        setCanUndo(false)
        setListening(true)
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
          const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
            ? 'audio/webm;codecs=opus'
            : 'audio/webm'
          const rec = new MediaRecorder(stream, { mimeType: mime })
          const chunks: Blob[] = []
          rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)
          rec.onstop = async () => {
            stream.getTracks().forEach((t) => t.stop())
            const blob = new Blob(chunks, { type: mime })
            await window.oneroof.preview.holdAudio(new Uint8Array(await blob.arrayBuffer()), mime)
          }
          rec.start(250)
          recorder.current = rec
        } catch {
          // No microphone (or not allowed): drawing and typing still work
          recorder.current = null
          setPointNote("Couldn't use the microphone. Type what to change instead")
        }
      } else {
        setListening(false)
        const rec = recorder.current
        recorder.current = null
        if (rec && rec.state !== 'inactive') rec.stop()
        else void window.oneroof.preview.holdAudio(new Uint8Array(0), 'audio/webm')
      }
    })
    const stopResult = window.oneroof.preview.onPointResult((r) => {
      setPointing(false)
      setListening(false)
      if (r?.ok) {
        setPointNote(`${r.summary} (${r.files.join(', ')})`)
        setCanUndo(true)
      } else if (r) setPointNote(r.error)
    })
    return () => {
      stopHold()
      stopResult()
    }
  }, [])

  async function undo(): Promise<void> {
    const files = await window.oneroof.preview.undoPoint()
    setCanUndo(false)
    setPointNote(files.length ? 'Undone: back to how it was' : 'Nothing to undo')
  }
  useEffect(() => {
    if (!pointNote) return
    const t = setTimeout(
      () => {
        setPointNote(null)
        setCanUndo(false)
      },
      canUndo ? 20_000 : 6000
    )
    return () => clearTimeout(t)
  }, [pointNote, canUndo])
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
            {listening
              ? 'Listening… draw, speak, then let go of Ctrl+Alt'
              : pointNote
                ? pointNote
                : pointing
                  ? 'Draw around it, then say what to change'
                  : live
                    ? s!.url!.replace(/^https?:\/\//, '').replace(/\/$/, '')
                    : s?.mode === 'desktop' && s.status === 'running'
                      ? 'Running in its own window'
                      : LABEL[s?.status ?? 'idle']}
          </span>
        </span>
        {canUndo && (
          <button className="qpv-undo" onClick={() => void undo()} title="Put the files back">
            Undo
          </button>
        )}
        {live && (
          <>
            <button
              className={`qpv-with${withAi === 'claude' ? ' is-claude' : ''}`}
              onClick={switchAi}
              title={
                withAi === 'claude'
                  ? 'Changes go to Claude in oneroof (good for bigger changes). Click for oneroof AI.'
                  : "oneroof's AI makes quick changes. Click to send them to Claude instead."
              }
            >
              {withAi === 'claude' ? 'Claude' : 'oneroof AI'}
            </button>
            <button
              className={`qpv-icon qpv-point${pointing ? ' is-on' : ''}`}
              onClick={() => void point()}
              aria-pressed={pointing}
              aria-label={pointing ? 'Stop drawing' : 'Point at something to change'}
              title={
                pointing
                  ? 'Stop drawing (Esc)'
                  : 'Point and change: circle something and say what to change'
              }
            >
              <Icon d="M2.6 9.6c-.7-2.6 1-5.6 4-6.4 3-.8 5.6.6 5.9 2.9.3 2.3-1.9 4.5-4.8 4.9-1.2.2-2.3 0-3.1-.5M5.4 10.6 3.8 12.6" />
            </button>
            <button
              className="qpv-icon"
              onClick={() => act('back')}
              aria-label="Go back"
              title="Back to the page before"
            >
              <Icon d="M8.5 3.5 5 7l3.5 3.5" />
            </button>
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
        {s && (live || busy || (s.mode === 'desktop' && s.status === 'running')) && (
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

      {s?.backend && <BackendLine b={s.backend} onInstallPython={() => act('install-python')} />}
      {live && s?.diagnosis && (
        <div className="qpv-doctor-strip">
          <Doctor d={s.diagnosis} onRetry={() => act('restart')} compact />
        </div>
      )}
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
            {s?.mode === 'desktop' && s.status === 'running' && (
              <div className="qpv-card">
                <h2>Your app is running in its own window</h2>
                <p>
                  Desktop apps open their own window, so look for it on your taskbar. Its output and
                  any errors show here.
                </p>
                <div className="qpv-card-actions">
                  <button className="btn btn--secondary" onClick={() => act('stop')}>
                    Close the app
                  </button>
                  <button className="btn btn--secondary" onClick={() => act('restart')}>
                    Restart the app
                  </button>
                </div>
              </div>
            )}
            {s?.mode === 'desktop' && s.status === 'stopped' && !s.error && (
              <div className="qpv-card">
                <h2>The app is closed</h2>
                <button className="btn btn--primary" onClick={() => act('restart')}>
                  Open it again
                </button>
              </div>
            )}
            {(s?.status === 'error' ||
              (s?.status === 'stopped' && (s.mode !== 'desktop' || s.error))) && (
              <div className="qpv-card">
                <h2>
                  {s.status === 'error' ? 'The project didn’t start' : 'The project is stopped'}
                </h2>
                {s.diagnosis ? (
                  <Doctor d={s.diagnosis} onRetry={() => act('restart')} />
                ) : (
                  <>
                    {s.error && <p>{s.error}</p>}
                    <button className="btn btn--primary" onClick={() => act('restart')}>
                      {s.status === 'error' ? 'Try again' : 'Start it'}
                    </button>
                  </>
                )}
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

type Diagnosis = NonNullable<
  NonNullable<Awaited<ReturnType<typeof window.oneroof.preview.get>>>['diagnosis']
>

// The preview doctor: what went wrong in plain words, and a Fix button
export function Doctor({
  d,
  onRetry,
  compact = false
}: {
  d: Diagnosis
  onRetry: () => void
  compact?: boolean
}): React.JSX.Element {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const askKey = d.fix?.kind === 'ask-key'
  async function fix(): Promise<void> {
    setBusy(true)
    setNote(null)
    try {
      const r = await window.oneroof.preview.fix(askKey ? value : undefined)
      setNote({ ok: r.ok, text: r.message })
      if (r.ok) setValue('')
    } catch {
      setNote({ ok: false, text: 'That did not work. Try again.' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={`qpv-doctor${compact ? ' is-compact' : ''}`}>
      <div className="qpv-doctor-text">
        <strong>{d.title}</strong>
        {!compact && <p>{d.explain}</p>}
        {d.where && !compact && <small>In {d.where}</small>}
      </div>
      {askKey && (
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={`Paste the value of ${d.fix?.name ?? 'the key'}`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      )}
      <div className="qpv-doctor-actions">
        {d.fix && (
          <button
            className="btn btn--primary"
            disabled={busy || (askKey && !value.trim())}
            onClick={() => void fix()}
            title={compact ? d.explain : undefined}
          >
            {busy ? 'Working…' : (d.fixLabel ?? 'Fix it')}
          </button>
        )}
        {!compact && (
          <button className="btn btn--secondary" disabled={busy} onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
      {note && <p className={note.ok ? 'qpv-doctor-ok' : 'qpv-doctor-err'}>{note.text}</p>}
    </div>
  )
}

type Backend = NonNullable<
  NonNullable<Awaited<ReturnType<typeof window.oneroof.preview.get>>>['backend']
>

const BACKEND_LABEL: Record<Backend['status'], string> = {
  idle: 'waiting',
  'needs-python': 'needs Python',
  'needs-node': 'needs Node.js',
  installing: 'installing',
  starting: 'starting',
  running: 'running',
  error: "didn't start",
  stopped: 'stopped'
}

// The backend's status, one line under the bar
export function BackendLine({
  b,
  onInstallPython
}: {
  b: Backend
  onInstallPython: () => void
}): React.JSX.Element {
  const busy = b.status === 'installing' || b.status === 'starting'
  return (
    <div className={`qpv-backend is-${b.status}`}>
      <i aria-hidden="true" />
      <span className="qpv-backend-text">
        <strong>
          {b.framework} backend{b.folder !== '.' ? ` (${b.folder})` : ''}
        </strong>{' '}
        {b.status === 'running' && b.url
          ? `running at ${b.url.replace(/^https?:\/\//, '')}`
          : busy && b.note
            ? b.note
            : (b.error ?? BACKEND_LABEL[b.status])}
      </span>
      {b.status === 'needs-python' && (
        <button
          className="btn btn--primary"
          onClick={onInstallPython}
          title="Installs Python 3.12 for your Windows user only, with winget"
        >
          Install Python
        </button>
      )}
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
