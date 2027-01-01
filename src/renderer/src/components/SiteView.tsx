import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BackendLine, Doctor } from '../quick/PreviewApp'
import { ClaudeIcon, RoofMark } from './shellIcons'

// The Site view: the project's live website, where the canvas is. oneroof runs
// the project and draws its page over the area marked here (the same locked-down
// view the quick tab uses; it moves to whichever of the two asked last). Point
// and change works right here.

type State = NonNullable<Awaited<ReturnType<typeof window.oneroof.preview.get>>>
type Result = Awaited<ReturnType<typeof window.oneroof.preview.point>>

const LABEL: Record<string, string> = {
  idle: 'Getting ready',
  'needs-node': 'Needs Node.js',
  'installing-node': 'Installing Node.js',
  installing: 'Installing packages',
  starting: 'Starting',
  running: 'Live on your computer',
  error: 'Didn’t start',
  stopped: 'Stopped'
}

// Desktop layout: the page is laid out at a common laptop width, shrunk when the area is narrower
const DESKTOP_WIDTH = 1366
const PHONE_WIDTH = 390

// The page is a native view drawn over the window, so anything that opens on
// top of the Site view (a dialog, a menu, a side panel) needs it out of the way
const COVERS = '[role="dialog"], .confirm-backdrop, .side-panel, .add-menu, .setup-backdrop'

const sameFolder = (a: string | null | undefined, b: string | null): boolean => {
  if (!a || !b) return false
  const n = (p: string): string =>
    p
      .replace(/[\\/]+/g, '/')
      .replace(/\/$/, '')
      .toLowerCase()
  return n(a) === n(b)
}

function Icon({ d }: { d: string }): React.JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d={d}
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export default function SiteView({
  folder,
  onCanvas
}: {
  folder: string | null
  onCanvas: () => void
}): React.JSX.Element {
  const [s, setS] = useState<State | null>(null)
  const [desktop, setDesktop] = useState(true)
  const [covered, setCovered] = useState(() => !!document.querySelector(COVERS))
  const [showLog, setShowLog] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const area = useRef<HTMLDivElement>(null)

  // The address bar: the page showing now, and what the person is typing
  const [page, setPage] = useState<string | null>(null)
  const [typing, setTyping] = useState<string | null>(null) // null: not editing
  const [goNote, setGoNote] = useState<string | null>(null)
  useEffect(() => {
    void window.oneroof.preview.page().then(setPage)
    return window.oneroof.preview.onPage(setPage)
  }, [])
  const go = async (): Promise<void> => {
    const text = (typing ?? '').trim()
    setTyping(null)
    if (!text) return
    const r = await window.oneroof.preview.go(text).catch(() => null)
    setGoNote(
      !r
        ? 'That page did not open'
        : !r.ok
          ? (r.message ?? null)
          : r.external
            ? 'Opened in your browser'
            : null
    )
  }
  useEffect(() => {
    if (!goNote) return
    const t = setTimeout(() => setGoNote(null), 4000)
    return () => clearTimeout(t)
  }, [goNote])

  // Follow the preview, and start this project's site
  useEffect(() => {
    const off = window.oneroof.preview.onState(setS)
    void window.oneroof.preview.get().then(setS)
    if (folder) {
      window.oneroof.preview
        .open(folder)
        .catch((err: unknown) =>
          setProblem(
            err instanceof Error
              ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
              : 'The site did not start'
          )
        )
    }
    return off
  }, [folder])

  // Something opened on top: a panel, a menu or a dialog
  useEffect(() => {
    const check = (): void => setCovered(!!document.querySelector(COVERS))
    const mo = new MutationObserver(check)
    mo.observe(document.body, { childList: true, subtree: true })
    return () => mo.disconnect()
  }, [])

  // A hover label that would land on the page (the rail's, the bars' around it)
  const [tipOver, setTipOver] = useState(false)
  useEffect(() => {
    let off: ReturnType<typeof setTimeout> | null = null
    const over = (e: MouseEvent): void => {
      const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]')
      const box = area.current?.getBoundingClientRect()
      let hit = false
      if (el && box) {
        const r = el.getBoundingClientRect()
        // where its label can reach: to the right, above or below the button
        hit =
          r.left - 160 < box.right &&
          r.right + 280 > box.left &&
          r.top - 44 < box.bottom &&
          r.bottom + 44 > box.top
      }
      if (off) clearTimeout(off)
      if (hit) setTipOver(true)
      else off = setTimeout(() => setTipOver(false), 120) // moving between buttons keeps it
    }
    document.addEventListener('mouseover', over)
    return () => {
      document.removeEventListener('mouseover', over)
      if (off) clearTimeout(off)
    }
  }, [])

  const mine = sameFolder(s?.folder, folder)
  const live = mine && s?.status === 'running' && !!s.url

  // While something covers it, a picture of the page stands in for it, so the
  // site doesn't vanish (nothing can be drawn over the live page itself)
  const [shot, setShot] = useState<string | null>(null)
  const [frozen, setFrozen] = useState(false)
  const cover = covered || tipOver
  useEffect(() => {
    let gone = false
    if (cover && live) {
      void window.oneroof.preview
        .snapshot()
        .catch(() => null)
        .then((url) => {
          if (gone) return
          if (url) setShot(url)
          setFrozen(true)
        })
    } else {
      const t = setTimeout(() => !gone && setFrozen(false), 0)
      return () => {
        gone = true
        clearTimeout(t)
      }
    }
    return () => {
      gone = true
    }
  }, [cover, live])

  // Tell oneroof where the page goes (and take it back from the quick tab when
  // this window is used again)
  useLayoutEffect(() => {
    const el = area.current
    if (!el || !live || frozen) {
      window.oneroof.preview.setRect(null)
      return
    }
    const send = (): void => {
      const r = el.getBoundingClientRect()
      if (r.width < 40 || r.height < 40) return
      const width = desktop ? r.width : Math.min(PHONE_WIDTH, r.width)
      const left = desktop ? r.left : r.left + (r.width - width) / 2
      window.oneroof.preview.setZoom(desktop ? Math.min(1, r.width / DESKTOP_WIDTH) : 1)
      window.oneroof.preview.setPhone(!desktop)
      window.oneroof.preview.setRect({ x: left, y: r.top, width, height: r.height })
    }
    send()
    const ro = new ResizeObserver(send)
    ro.observe(el)
    window.addEventListener('resize', send)
    window.addEventListener('focus', send)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', send)
      window.removeEventListener('focus', send)
    }
  }, [live, desktop, frozen])

  // Leaving the Site view: take the page away (the project keeps running)
  useEffect(() => () => window.oneroof.preview.setRect(null), [])

  const act = (type: string): void => window.oneroof.preview.action({ type })

  // ───── Point and change ─────
  const [pointing, setPointing] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [canUndo, setCanUndo] = useState(false)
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
  const showResult = (r: Result): void => {
    if (r?.ok && r.files.length) {
      setNote(`${r.summary} (${r.files.join(', ')})`)
      setCanUndo(true)
    } else if (r?.ok) setNote(r.summary)
    else if (r) setNote(r.error)
  }
  async function point(): Promise<void> {
    if (pointing) {
      window.oneroof.preview.cancelPoint()
      return
    }
    setPointing(true)
    setNote(null)
    setCanUndo(false)
    try {
      showResult(await window.oneroof.preview.point())
    } catch {
      setNote("Couldn't start drawing. Reload the site and try again.")
    } finally {
      setPointing(false)
    }
  }

  // Holding Ctrl+Alt over the page: draw while speaking, let go to send
  const recorder = useRef<MediaRecorder | null>(null)
  const [listening, setListening] = useState(false)
  useEffect(() => {
    const offHold = window.oneroof.preview.onHold(async (on) => {
      if (on) {
        setPointing(true)
        setNote(null)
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
          recorder.current = null
          setNote("Couldn't use the microphone. Type what to change instead")
        }
      } else {
        setListening(false)
        const rec = recorder.current
        recorder.current = null
        if (rec && rec.state !== 'inactive') rec.stop()
        else void window.oneroof.preview.holdAudio(new Uint8Array(0), 'audio/webm')
      }
    })
    const offResult = window.oneroof.preview.onPointResult((r) => {
      setPointing(false)
      setListening(false)
      showResult(r)
    })
    return () => {
      offHold()
      offResult()
    }
  }, [])

  async function undo(): Promise<void> {
    const files = await window.oneroof.preview.undoPoint()
    setCanUndo(false)
    setNote(files.length ? 'Undone: back to how it was' : 'Nothing to undo')
  }
  useEffect(() => {
    if (!note) return
    const t = setTimeout(
      () => {
        setNote(null)
        setCanUndo(false)
      },
      canUndo ? 20_000 : 6000
    )
    return () => clearTimeout(t)
  }, [note, canUndo])

  const busy =
    mine && !!s && ['idle', 'installing-node', 'installing', 'starting'].includes(s.status)
  const status = listening
    ? 'Listening… draw, speak, then let go of Ctrl+Alt'
    : note
      ? note
      : pointing
        ? 'Draw around something, then say what to change'
        : live
          ? s!.url!.replace(/^https?:\/\//, '').replace(/\/$/, '')
          : mine && s?.mode === 'desktop' && s.status === 'running'
            ? 'Running in its own window'
            : LABEL[(mine && s?.status) || 'idle']

  if (!folder) {
    return (
      <section className="site-view" aria-label="Site">
        <div className="site-empty">
          <h2>No project here yet</h2>
          <p>Pick a project folder on the canvas and its site shows here.</p>
          <button className="btn btn--primary" onClick={onCanvas}>
            Go to the canvas
          </button>
        </div>
      </section>
    )
  }

  return (
    <section className="site-view" aria-label="Site">
      <header className="site-bar">
        <span
          className={`site-status is-${(mine && s?.status) || 'idle'}`}
          title={s?.url ?? undefined}
        >
          <i />
          {live && !listening && !note && !pointing && !goNote ? (
            <input
              className="site-address"
              aria-label="Page address"
              spellCheck={false}
              value={typing ?? (page ?? s!.url!).replace(/^https?:\/\//, '')}
              onFocus={(e) => {
                setTyping(e.currentTarget.value)
                requestAnimationFrame(() => e.currentTarget?.select())
              }}
              onChange={(e) => setTyping(e.target.value)}
              onBlur={() => setTyping(null)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void go()
                  e.currentTarget.blur()
                }
                if (e.key === 'Escape') {
                  setTyping(null)
                  e.currentTarget.blur()
                }
              }}
            />
          ) : (
            <span>{goNote ?? status}</span>
          )}
        </span>
        <span className="site-gap" />
        {canUndo && (
          <button className="site-undo" onClick={() => void undo()} title="Put the files back">
            Undo
          </button>
        )}
        {live && (
          <>
            <button
              className={`icon-btn site-point${pointing ? ' is-on' : ''}`}
              onClick={() => void point()}
              aria-pressed={pointing}
              aria-label={pointing ? 'Stop drawing' : 'Point and change'}
              data-tip={
                pointing ? 'Stop drawing (Esc)' : 'Point and change: circle it, say what to change'
              }
            >
              <Icon d="M2.6 9.6c-.7-2.6 1-5.6 4-6.4 3-.8 5.6.6 5.9 2.9.3 2.3-1.9 4.5-4.8 4.9-1.2.2-2.3 0-3.1-.5M5.4 10.6 3.8 12.6" />
            </button>
            <button
              className={`icon-btn site-with${withAi === 'claude' ? ' is-claude' : ''}`}
              onClick={switchAi}
              aria-label={
                withAi === 'claude' ? 'Changes go to Claude' : "Changes go to oneroof's AI"
              }
              data-tip={
                withAi === 'claude'
                  ? 'Claude makes the change (bigger ones). Click for oneroof AI'
                  : 'oneroof AI makes the change (quick ones). Click for Claude'
              }
            >
              {withAi === 'claude' ? <ClaudeIcon size={14} /> : <RoofMark size={16} />}
            </button>
            <span className="site-sep" aria-hidden="true" />
            <button
              className="icon-btn"
              onClick={() => act('back')}
              aria-label="Go back"
              data-tip="Back"
            >
              <Icon d="M8.5 3.5 5 7l3.5 3.5" />
            </button>
            <button
              className="icon-btn"
              onClick={() => act('reload')}
              aria-label="Reload"
              data-tip="Reload"
            >
              <Icon d="M11.5 7a4.5 4.5 0 1 1-1.3-3.2M11.5 2.5v2.8H8.7" />
            </button>
            <button
              className="icon-btn"
              onClick={() => setDesktop((d) => !d)}
              aria-pressed={!desktop}
              aria-label={desktop ? 'Show the phone layout' : 'Show the desktop layout'}
              data-tip={desktop ? 'Phone layout' : 'Desktop layout'}
            >
              {desktop ? (
                <Icon d="M5 1.8h4a.8.8 0 0 1 .8.8v8.8a.8.8 0 0 1-.8.8H5a.8.8 0 0 1-.8-.8V2.6a.8.8 0 0 1 .8-.8ZM6.3 10.2h1.4" />
              ) : (
                <Icon d="M2 3h10v6.5H2zM5 12h4M7 9.5V12" />
              )}
            </button>
            <button
              className="icon-btn"
              onClick={() => act('open-external')}
              aria-label="Open in your browser"
              data-tip="Open in your browser"
            >
              <Icon d="M8 2.5h3.5V6M11.5 2.5 6.5 7.5M10 8.5v3H2.5V4h3" />
            </button>
          </>
        )}
        {mine && s && (live || busy || (s.mode === 'desktop' && s.status === 'running')) && (
          <button
            className="icon-btn"
            onClick={() => act('stop')}
            aria-label="Stop the site"
            data-tip="Stop"
          >
            <Icon d="M4 4h6v6H4z" />
          </button>
        )}
      </header>

      {mine && s?.backend && (
        <BackendLine b={s.backend} onInstallPython={() => act('install-python')} />
      )}
      {live && s?.diagnosis && (
        <div className="site-doctor-strip">
          <Doctor d={s.diagnosis} onRetry={() => act('restart')} compact />
        </div>
      )}

      <div className={`site-area${live ? ' is-live' : ''}${desktop ? '' : ' is-phone'}`} ref={area}>
        {live && frozen && shot && (
          <img
            className={`site-shot${desktop ? '' : ' is-phone'}`}
            src={shot}
            alt=""
            draggable={false}
          />
        )}
        {!live && (
          <div className="site-body">
            {problem && <p className="site-problem">{problem}</p>}
            {!mine && s && (
              <div className="qpv-card">
                <h2>The quick tab is showing another project</h2>
                <button
                  className="btn btn--primary"
                  onClick={() => void window.oneroof.preview.open(folder)}
                >
                  Show this project here
                </button>
              </div>
            )}
            {(busy || (!s && !problem)) && (
              <div className="qpv-wait">
                <span className="qpv-spin" aria-hidden="true" />
                <p>{(mine && s?.note) || 'Starting your site…'}</p>
              </div>
            )}
            {mine && s?.status === 'needs-node' && (
              <div className="qpv-card">
                <h2>This project needs Node.js</h2>
                <p>
                  {s.error?.startsWith('Couldn')
                    ? s.error
                    : 'oneroof can install it just for itself: the official Node.js from nodejs.org, kept in oneroof’s own folder. No admin prompt, nothing else changes. About 30 MB.'}
                </p>
                <button className="btn btn--primary" onClick={() => act('install-node')}>
                  Install Node.js for oneroof
                </button>
              </div>
            )}
            {mine && s?.mode === 'desktop' && s.status === 'running' && (
              <div className="qpv-card">
                <h2>Your app is running in its own window</h2>
                <p>Desktop apps open their own window, so look for it on your taskbar.</p>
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
            {mine && (s?.status === 'error' || s?.status === 'stopped') && s.mode !== 'desktop' && (
              <div className="qpv-card">
                <h2>{s.status === 'error' ? 'The site didn’t start' : 'The site is stopped'}</h2>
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
            {mine && s && s.log.length > 0 && !busy && (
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
    </section>
  )
}
