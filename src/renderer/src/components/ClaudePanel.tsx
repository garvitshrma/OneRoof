import { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { setClaudeOpen } from '../stores/claude'
import { confirmDialog } from './confirm'
import { useTheme } from '../theme'
import { FONT, termTheme } from './termStyle'

// The Claude panel: the person's own Claude Code, in their project folder,
// drawn inside oneroof's colours. oneroof adds the frame (header, status,
// starter buttons); Claude Code's own screen inside is shown as it is.

type Status = Awaited<ReturnType<typeof window.oneroof.claude.status>>

const STARTERS = [
  {
    label: 'Explain this project',
    prompt:
      'Explain what this project is and how it is put together, in plain words for someone new to code.'
  },
  {
    label: 'Fix the errors',
    prompt:
      'Use get_preview to read the errors from my running site, fix them, and check the result with look_at_preview.'
  },
  {
    label: 'Make my site look better',
    prompt:
      'Use look_at_preview to look at my site on desktop and phone, then suggest three improvements I can say yes or no to. Do not change anything yet.'
  }
]

// The same folder, however it's written (Windows ignores case and slash direction)
const sameFolder = (a: unknown, b: string | null): boolean => {
  if (typeof a !== 'string' || !b) return false
  const n = (p: string): string =>
    p
      .replace(/[\\/]+/g, '/')
      .replace(/\/$/, '')
      .toLowerCase()
  return n(a) === n(b)
}
const folderOf = (payload: unknown): unknown =>
  payload && typeof payload === 'object' ? (payload as { folder?: unknown }).folder : undefined

// The model and effort choices, as Claude Code's /model and /effort accept them
const MODELS: Array<[string, string]> = [
  ['opus', 'Opus'],
  ['sonnet', 'Sonnet'],
  ['haiku', 'Haiku'],
  ['opusplan', 'Opus plans, Sonnet builds'],
  ['default', 'My plan’s default']
]
const EFFORTS: Array<[string, string]> = [
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
  ['xhigh', 'Extra high'],
  ['max', 'Max']
]
type Usage = Awaited<ReturnType<typeof window.oneroof.claude.usage>>

const resets = (ms?: number): string => {
  if (!ms) return ''
  const d = new Date(ms)
  const today = new Date().toDateString() === d.toDateString()
  return today
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { weekday: 'short', hour: 'numeric' })
}

// A small menu in oneroof's own style (the system's dropdown can't be styled on Windows).
// Opens upwards, since it sits just above the message box.
function Pick({
  label,
  title,
  options,
  current,
  disabled,
  onPick
}: {
  label: string
  title: string
  options: Array<[string, string]>
  current: string | null
  disabled?: boolean
  onPick: (id: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const items = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (!open) return
    const start = Math.max(
      0,
      options.findIndex(([id]) => id === current)
    )
    items.current[start]?.focus()
    const away = (e: PointerEvent): void => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [open, options, current])

  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      setOpen(false)
      box.current?.querySelector<HTMLButtonElement>('.claude-pick-button')?.focus()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const list = items.current.filter(Boolean) as HTMLButtonElement[]
    const at = list.indexOf(document.activeElement as HTMLButtonElement)
    const next = (at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length
    list[next]?.focus()
  }

  return (
    <div className="claude-pick" ref={box} onKeyDown={onKey}>
      <button
        type="button"
        className="claude-pick-button"
        title={title}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span>{label}</span>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path
            d="M2.5 6 5 3.5 7.5 6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {open && (
        <div className="claude-pick-menu" role="menu">
          {options.map(([id, name], i) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={id === current}
              ref={(el) => {
                items.current[i] = el
              }}
              className={`claude-pick-item${id === current ? ' is-current' : ''}`}
              onClick={() => {
                setOpen(false)
                if (id !== current) onPick(id)
              }}
            >
              <span>{name}</span>
              {id === current && (
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                  <path
                    d="M3 7.4 5.8 10 11 4.4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// Model, effort and how much of the plan is used, right by the message box
function ClaudeMeta({ folder, running }: { folder: string; running: boolean }): React.JSX.Element {
  const [usage, setUsage] = useState<Usage>(null)
  useEffect(() => {
    const load = (): void => {
      window.oneroof.claude
        .usage(folder)
        .then(setUsage)
        .catch(() => {})
    }
    load()
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [folder])

  // Typed into Claude like a person would: /model sonnet, /effort high
  const tell = (command: string): void => {
    void window.oneroof.claude.prompt(folder, command)
  }
  const limit = (
    name: string,
    l?: { percent: number; resetsAt?: number }
  ): React.JSX.Element | null =>
    l ? (
      <span
        className={`claude-chip${l.percent >= 80 ? ' is-high' : ''}`}
        title={l.resetsAt ? `Resets ${resets(l.resetsAt)}` : undefined}
      >
        {name} {Math.round(l.percent)}%
        {l.resetsAt && l.percent >= 50 ? <small> · resets {resets(l.resetsAt)}</small> : null}
      </span>
    ) : null

  const model = usage?.model ?? ''
  const currentModel =
    MODELS.find(([id]) => id !== 'default' && model.toLowerCase().includes(id))?.[0] ?? null
  return (
    <div className="claude-meta">
      <Pick
        label={model || 'Model'}
        title="Which Claude model answers"
        options={MODELS}
        current={currentModel}
        disabled={!running}
        onPick={(id) => tell(`/model ${id}`)}
      />
      <Pick
        label={
          usage?.effort
            ? `${EFFORTS.find(([id]) => id === usage.effort)?.[1] ?? usage.effort} effort`
            : 'Effort'
        }
        title="How hard Claude thinks before answering"
        options={EFFORTS}
        current={usage?.effort ?? null}
        disabled={!running}
        onPick={(id) => tell(`/effort ${id}`)}
      />
      <span className="claude-meta-gap" />
      {limit('5-hour', usage?.fiveHour)}
      {limit('Week', usage?.week)}
      {usage?.context !== undefined && (
        <span className="claude-chip" title="How full Claude's memory of this conversation is">
          Context {Math.round(usage.context)}%
        </span>
      )}
    </div>
  )
}

// A picture in a paste or a drop (a screenshot, a copied image, an image file)
const pictureIn = (items: DataTransferItemList | null | undefined): File | null => {
  for (const item of Array.from(items ?? [])) {
    if (item.kind === 'file' && /^image\/(png|jpe?g|gif|webp)$/.test(item.type))
      return item.getAsFile()
  }
  return null
}
// Saved for Claude to read; its path, in quotes (Windows folder names have spaces)
async function savePicture(file: File): Promise<string> {
  const ext = file.type.split('/')[1] ?? 'png'
  const path = await window.oneroof.claude.saveImage(new Uint8Array(await file.arrayBuffer()), ext)
  return `"${path}" `
}
const cleanError = (err: unknown): string =>
  err instanceof Error
    ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : 'That picture could not be added'

export default function ClaudePanel({ folder }: { folder: string | null }): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [working, setWorking] = useState(false)
  const [ended, setEnded] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  // One-click install: null (not started), the installer's latest line, or done
  const [install, setInstall] = useState<{ busy: boolean; line: string; error?: string } | null>(
    null
  )
  const box = useRef<HTMLTextAreaElement>(null)
  const lastKey = useRef(0)
  const quiet = useRef<ReturnType<typeof setTimeout> | null>(null)
  const theme = useTheme()

  const refresh = useCallback(() => {
    window.oneroof.claude
      .status(folder ?? undefined)
      .then(setStatus)
      .catch(() => {})
  }, [folder])

  // The terminal: made once, kept while the panel is open
  useEffect(() => {
    if (!host.current) return
    const t = new Terminal({
      fontFamily: FONT,
      fontSize: 13,
      fontWeight: 400,
      fontWeightBold: 700,
      lineHeight: 1.3,
      cursorBlink: true,
      scrollback: 5000,
      allowTransparency: false,
      theme: termTheme()
    })
    const f = new FitAddon()
    t.loadAddon(f)
    t.open(host.current)
    term.current = t
    fit.current = f
    // Ctrl+C copies when text is selected (otherwise it stops Claude, as usual);
    // Ctrl+V pastes like everywhere else
    t.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'c' && t.hasSelection()) {
        void navigator.clipboard.writeText(t.getSelection())
        t.clearSelection()
        return false
      }
      if (mod && e.key.toLowerCase() === 'v') return false // the browser's paste event handles it
      return true
    })
    // A pasted picture (a screenshot, say): saved, and its path typed in for Claude
    const onPaste = (e: ClipboardEvent): void => {
      const file = pictureIn(e.clipboardData?.items)
      if (!file || !folder) return
      e.preventDefault()
      e.stopPropagation()
      savePicture(file)
        .then((p) => t.paste(p))
        .catch((err) => setProblem(cleanError(err)))
    }
    const hostEl = host.current
    hostEl.addEventListener('paste', onPaste, true)
    const typed = t.onData((d) => {
      lastKey.current = Date.now()
      if (folder) window.oneroof.claude.write(folder, d)
    })
    const resize = (): void => {
      try {
        f.fit()
        if (folder) window.oneroof.claude.resize(folder, t.cols, t.rows)
      } catch {
        /* not visible yet */
      }
    }
    const ro = new ResizeObserver(resize)
    ro.observe(host.current)
    resize()
    // Measure the letters again once the font has loaded
    void document.fonts.load(`13px ${FONT}`).then(() => {
      if (term.current !== t) return
      t.options.fontFamily = FONT
      resize()
    })
    // What this project's Claude did while the panel was closed (or another project showed)
    if (folder) {
      window.oneroof.claude
        .buffer(folder)
        .then((b) => b && t.write(b))
        .catch(() => {})
    }
    // Only this project's Claude: the others keep running out of sight
    const offData = window.oneroof.claude.on('data', (p) => {
      if (!sameFolder(folderOf(p), folder)) return
      t.write(String((p as { data?: unknown }).data ?? ''))
      // Output that isn't just the echo of typing means Claude is working
      if (Date.now() - lastKey.current > 500) {
        setWorking(true)
        if (quiet.current) clearTimeout(quiet.current)
        quiet.current = setTimeout(() => setWorking(false), 1400)
      }
    })
    const offExit = window.oneroof.claude.on('exit', (p) => {
      if (!sameFolder(folderOf(p), folder)) return
      setEnded(true)
      setWorking(false)
      refresh()
    })
    const offStart = window.oneroof.claude.on('started', (p) => {
      if (!sameFolder(folderOf(p), folder)) return
      setEnded(false)
      refresh()
    })
    refresh()
    return () => {
      ro.disconnect()
      hostEl.removeEventListener('paste', onPaste, true)
      typed.dispose()
      offData()
      offExit()
      offStart()
      t.dispose()
      term.current = null
    }
  }, [refresh, folder])

  // Follow oneroof's light and dark themes
  useEffect(() => {
    if (term.current) term.current.options.theme = termTheme()
  }, [theme])

  const start = useCallback(
    async (prompt?: string) => {
      if (!folder) return
      setProblem(null)
      const t = term.current
      if (t && !status?.running) t.clear()
      try {
        if (status?.running && status.folder && prompt) {
          await window.oneroof.claude.prompt(folder, prompt)
        } else {
          const s = await window.oneroof.claude.start(folder, t?.cols ?? 100, t?.rows ?? 30, prompt)
          setStatus(s)
        }
        setEnded(false)
        if (box.current) box.current.focus()
        else t?.focus()
      } catch (err) {
        setProblem(
          err instanceof Error
            ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
            : 'Claude did not start'
        )
      }
    },
    [folder, status]
  )

  // Opening the panel for a project starts Claude there
  useEffect(() => {
    if (!(status && status.found && !status.running && folder && !ended)) return
    const t = setTimeout(() => void start(), 0) // after this render
    return () => clearTimeout(t)
    // start once per folder and status change, not on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status?.found, status?.running, folder])

  // oneroof's own message box: the person types here, it goes to Claude
  const sendDraft = (): void => {
    const text = draft.trim()
    if (!text || !folder) return
    setDraft('')
    void start(text)
  }

  const name = folder ? folder.split(/[\\/]/).filter(Boolean).pop() : null
  const state = !status
    ? 'Checking…'
    : !status.found
      ? 'Not installed'
      : ended
        ? 'Stopped'
        : !status.running
          ? 'Starting…'
          : working
            ? 'Claude is working…'
            : 'Ready'

  return (
    <aside
      className="claude-panel"
      aria-label="Claude"
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.items).some((i) => i.type.startsWith('image/'))) {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDrop={(e) => {
        const file = pictureIn(e.dataTransfer.items)
        if (!file) return
        e.preventDefault()
        savePicture(file)
          .then((p) => {
            setDraft((d) => (d && !d.endsWith(' ') ? `${d} ${p}` : `${d}${p}`))
            box.current?.focus()
          })
          .catch((err) => setProblem(cleanError(err)))
      }}
    >
      <header className="claude-head">
        <div className="claude-title">
          <span className={`claude-dot${working ? ' is-busy' : status?.running ? ' is-on' : ''}`} />
          <div>
            <strong>Claude</strong>
            <small>{name ? `working in ${name}` : 'no project open'}</small>
          </div>
        </div>
        <span className="claude-state">{state}</span>
        <button
          className="ai-icon-btn"
          aria-label="Start Claude again"
          data-tip="Start again"
          disabled={!folder || !status?.found}
          onClick={async () => {
            if (!folder) return
            await window.oneroof.claude.stop(folder)
            setEnded(false)
            term.current?.clear()
            const s = await window.oneroof.claude.status(folder)
            setStatus(s)
            void start()
          }}
        >
          ↻
        </button>
        <button
          className="ai-icon-btn"
          aria-label="Hide Claude"
          onClick={() => setClaudeOpen(false)}
        >
          ×
        </button>
      </header>

      {status && !status.found ? (
        <div className="claude-empty">
          <p>
            <strong>Claude Code isn&apos;t on this computer yet.</strong> oneroof can install it for
            you with Anthropic&apos;s official installer. Then sign in once with your Claude account
            (Pro or Max) and it works here, with eyes on your preview.
          </p>
          {install?.busy && (
            <div className="claude-installing" role="status">
              <span className="claude-dot is-busy" />
              <span>Installing Claude Code… {install.line && <small>{install.line}</small>}</span>
            </div>
          )}
          {install?.error && <div className="message message--error">{install.error}</div>}
          <div className="claude-starters">
            <button
              className="btn btn--primary"
              disabled={install?.busy}
              onClick={async () => {
                // Ask first: nothing is installed without a yes
                const yes = await confirmDialog({
                  title: 'Install Claude Code?',
                  body: "oneroof will run Anthropic's official installer from claude.ai. It installs Claude Code for your Windows user only (no administrator rights) and takes a minute or two. Afterwards you sign in once with your Claude account (Pro or Max).",
                  confirmLabel: 'Install',
                  cancelLabel: 'Not now'
                })
                if (!yes) return
                setInstall({ busy: true, line: '' })
                const off = window.oneroof.claude.on('install-progress', (l) =>
                  setInstall((x) => (x ? { ...x, line: String(l) } : x))
                )
                try {
                  const r = await window.oneroof.claude.install()
                  setInstall(r.ok ? null : { busy: false, line: '', error: r.error })
                  if (r.ok) refresh() // found now: the panel starts Claude by itself
                } catch (err) {
                  setInstall({
                    busy: false,
                    line: '',
                    error: err instanceof Error ? err.message : 'The installer did not run'
                  })
                } finally {
                  off()
                }
              }}
            >
              {install?.busy ? 'Installing…' : 'Install Claude Code'}
            </button>
            <button className="btn btn--secondary" disabled={install?.busy} onClick={refresh}>
              Check again
            </button>
            <button className="btn-link" onClick={() => window.oneroof.claude.installPage()}>
              Install it myself
            </button>
          </div>
        </div>
      ) : !folder ? (
        <div className="claude-empty">
          <p>Open a project with a folder first. Claude works inside your project&apos;s folder.</p>
        </div>
      ) : (
        <div className="claude-starters">
          {STARTERS.map((s) => (
            <button key={s.label} className="chip-btn" onClick={() => start(s.prompt)}>
              {s.label}
            </button>
          ))}
        </div>
      )}

      {problem && <div className="message message--error">{problem}</div>}
      {ended && (
        <div className="claude-ended">
          Claude stopped.{' '}
          <button className="btn-link" onClick={() => start()}>
            Start again
          </button>
        </div>
      )}

      <div
        className="claude-term"
        onClick={() => term.current?.focus()}
        style={{ display: status && !status.found ? 'none' : undefined }}
      >
        <div className="claude-term-inner" ref={host} style={{ height: 'calc(100% - 16px)' }} />
      </div>
      {status?.found && folder && <ClaudeMeta folder={folder} running={!!status.running} />}
      {status?.found && folder && (
        <form
          className="claude-ask"
          onSubmit={(e) => {
            e.preventDefault()
            sendDraft()
          }}
        >
          <textarea
            ref={box}
            rows={1}
            value={draft}
            placeholder="Tell Claude what to change… (paste or drop a picture too)"
            onPaste={(e) => {
              const file = pictureIn(e.clipboardData.items)
              if (!file) return
              e.preventDefault()
              savePicture(file)
                .then((p) => setDraft((d) => (d && !d.endsWith(' ') ? `${d} ${p}` : `${d}${p}`)))
                .catch((err) => setProblem(cleanError(err)))
            }}
            onChange={(e) => {
              setDraft(e.target.value)
              const el = e.target
              el.style.height = 'auto'
              el.style.height = `${Math.min(el.scrollHeight, 120)}px`
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                sendDraft()
              }
            }}
          />
          <button
            className="claude-send"
            type="submit"
            disabled={!draft.trim()}
            aria-label="Send to Claude"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M8 13V3M3.5 7.5 8 3l4.5 4.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </form>
      )}
      <p className="claude-foot">
        When Claude asks a question with choices, click inside its window and use the arrow keys and
        Enter. It can see your preview through oneroof and asks before putting anything online.
      </p>
    </aside>
  )
}
