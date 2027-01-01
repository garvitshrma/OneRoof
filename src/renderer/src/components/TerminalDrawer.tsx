import { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { setTerminalOpen, toggleTerminal, useTerminal } from '../stores/terminal'
import { TERMINAL_FONT as FONT, termTheme } from './termStyle'
import { useTheme } from '../theme'

// The terminal drawer: the person's own shell in the project folder, under
// the canvas. Several tabs per project; they keep running when the drawer is
// closed or another project is showing. Only the person types here.

type Tab = Awaited<ReturnType<typeof window.oneroof.terminal.list>>[number]
type ShellChoice = Awaited<ReturnType<typeof window.oneroof.terminal.shells>>[number]

const idOf = (payload: unknown): string =>
  payload && typeof payload === 'object' ? String((payload as { id?: unknown }).id ?? '') : ''

const clean = (err: unknown, fallback: string): string =>
  err instanceof Error
    ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : fallback

// One terminal screen. Made once per tab and kept while the drawer is open,
// so switching tabs is instant and nothing is redrawn.
function Screen({
  tab,
  active,
  onReady,
  onRestart
}: {
  tab: Tab
  active: boolean
  onReady: (id: string, t: Terminal | null) => void
  onRestart: (id: string) => void
}): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const ended = useRef(!tab.running)
  const theme = useTheme()

  useEffect(() => {
    ended.current = !tab.running
  }, [tab.running])

  useEffect(() => {
    if (!host.current) return
    const t = new Terminal({
      fontFamily: FONT,
      fontSize: 13,
      lineHeight: 1.25,
      cursorBlink: true,
      scrollback: 8000,
      allowTransparency: false,
      theme: termTheme()
    })
    const f = new FitAddon()
    t.loadAddon(f)
    t.open(host.current)
    term.current = t
    fit.current = f
    onReady(tab.id, t)

    // Ctrl+C copies when text is selected (otherwise it stops the running command),
    // Ctrl+V pastes, and Ctrl+` is left for oneroof (it shows and hides the drawer)
    t.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key === '`') return false
      if (mod && e.key.toLowerCase() === 'c' && t.hasSelection()) {
        void navigator.clipboard.writeText(t.getSelection())
        t.clearSelection()
        return false
      }
      if (mod && e.key.toLowerCase() === 'v') return false // the browser's paste event handles it
      return true
    })
    const typed = t.onData((d) => {
      if (ended.current) {
        if (d === '\r') onRestart(tab.id)
        return
      }
      window.oneroof.terminal.write(tab.id, d)
    })
    const resize = (): void => {
      if (!host.current || host.current.offsetParent === null) return // hidden tab
      try {
        f.fit()
        window.oneroof.terminal.resize(tab.id, t.cols, t.rows)
      } catch {
        /* not measurable yet */
      }
    }
    const ro = new ResizeObserver(resize)
    ro.observe(host.current)
    resize()
    void document.fonts.load(`13px ${FONT}`).then(() => {
      if (term.current !== t) return
      t.options.fontFamily = FONT
      resize()
    })

    // What this terminal printed while the drawer was closed, then what comes next
    let off: (() => void) | null = null
    let gone = false
    void window.oneroof.terminal
      .buffer(tab.id)
      .then((b) => {
        if (gone) return
        if (b) t.write(b)
        off = window.oneroof.terminal.on('data', (p) => {
          if (idOf(p) !== tab.id) return
          t.write(String((p as { data?: unknown }).data ?? ''))
        })
      })
      .catch(() => {})
    const offExit = window.oneroof.terminal.on('exit', (p) => {
      if (idOf(p) !== tab.id) return
      t.write('\r\n\x1b[2m[The shell ended. Press Enter to start it again.]\x1b[0m\r\n')
    })
    return () => {
      gone = true
      ro.disconnect()
      typed.dispose()
      off?.()
      offExit()
      onReady(tab.id, null)
      t.dispose()
      term.current = null
    }
    // one terminal per tab, made once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id])

  // Showing this tab: fit it to the space and put the cursor in it
  useEffect(() => {
    if (!active) return
    const t = term.current
    const f = fit.current
    const r = requestAnimationFrame(() => {
      if (!t || !f) return
      try {
        f.fit()
        window.oneroof.terminal.resize(tab.id, t.cols, t.rows)
      } catch {
        /* not measurable yet */
      }
      t.focus()
    })
    return () => cancelAnimationFrame(r)
  }, [active, tab.id])

  useEffect(() => {
    if (term.current) term.current.options.theme = termTheme()
  }, [theme])

  return (
    <div className="term-screen" hidden={!active} role="tabpanel" id={`term-${tab.id}`}>
      <div className="term-screen-inner" ref={host} />
    </div>
  )
}

export default function TerminalDrawer({ folder }: { folder: string | null }): React.JSX.Element {
  const expanded = useTerminal((s) => s.open)
  const height = useTerminal((s) => s.height)
  const setHeight = useTerminal((s) => s.setHeight)
  const [tabs, setTabs] = useState<Tab[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [shells, setShells] = useState<ShellChoice[]>([])
  const [menu, setMenu] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const terms = useRef(new Map<string, Terminal>())
  const menuBox = useRef<HTMLDivElement>(null)
  const [loaded, setLoaded] = useState(false)

  const onReady = useCallback((id: string, t: Terminal | null) => {
    if (t) terms.current.set(id, t)
    else terms.current.delete(id)
  }, [])

  const size = (): { cols: number; rows: number } => {
    const t = active ? terms.current.get(active) : undefined
    return { cols: t?.cols ?? 100, rows: t?.rows ?? 16 }
  }

  const open = useCallback(
    async (shell?: string) => {
      if (!folder) return
      setMenu(false)
      setProblem(null)
      try {
        const { cols, rows } = size()
        const tab = await window.oneroof.terminal.open(folder, shell, cols, rows)
        setTabs((list) => [...list, tab])
        setActive(tab.id)
      } catch (err) {
        setProblem(clean(err, 'The terminal did not start'))
      }
    },
    // size reads the active terminal at call time
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [folder, active]
  )

  // This project's terminals (they may have been running all along); a first one if none.
  // The drawer is made again for each project (key={folder}), so this runs once.
  useEffect(() => {
    if (!folder) return
    let gone = false
    void Promise.all([window.oneroof.terminal.list(folder), window.oneroof.terminal.shells()])
      .then(([list, sh]) => {
        if (gone) return
        setShells(sh)
        setTabs(list)
        setActive(list.length ? list[list.length - 1].id : null)
        setLoaded(true)
      })
      .catch(() => {})
    return () => {
      gone = true
    }
  }, [folder])

  // Opened with no terminal yet: start one (nothing starts while the drawer is just a bar)
  useEffect(() => {
    if (!(expanded && loaded && folder && !tabs.length)) return
    const t = setTimeout(() => void open(), 0)
    return () => clearTimeout(t)
    // only when it's opened or the terminals have loaded
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, loaded])

  // Running or ended, as the shells do it
  useEffect(() => {
    const mark = (id: string, running: boolean, code?: number): void =>
      setTabs((list) =>
        list.map((t) =>
          t.id === id ? { ...t, running, exitCode: running ? null : (code ?? 0) } : t
        )
      )
    const offExit = window.oneroof.terminal.on('exit', (p) =>
      mark(idOf(p), false, Number((p as { code?: unknown }).code ?? 0))
    )
    const offClosed = window.oneroof.terminal.on('closed', (p) => {
      const id = idOf(p)
      setTabs((list) => list.filter((t) => t.id !== id))
    })
    return () => {
      offExit()
      offClosed()
    }
  }, [])

  // The tab on show: the chosen one, or the last one if that one went away
  const shown = tabs.some((t) => t.id === active)
    ? active
    : tabs.length
      ? tabs[tabs.length - 1].id
      : null

  const restart = useCallback(async (id: string) => {
    const t = terms.current.get(id)
    try {
      const tab = await window.oneroof.terminal.restart(id, t?.cols ?? 100, t?.rows ?? 16)
      if (!tab) return
      t?.reset()
      setTabs((list) => list.map((x) => (x.id === id ? tab : x)))
    } catch (err) {
      setProblem(clean(err, 'The terminal did not start again'))
    }
  }, [])

  const close = async (id: string): Promise<void> => {
    await window.oneroof.terminal.close(id).catch(() => {})
    setTabs((list) => list.filter((t) => t.id !== id))
  }

  // The shell picker closes on a click elsewhere or Escape
  useEffect(() => {
    if (!menu) return
    const away = (e: PointerEvent): void => {
      if (!menuBox.current?.contains(e.target as Node)) setMenu(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenu(false)
    }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', esc)
    menuBox.current?.querySelector<HTMLButtonElement>('.term-menu button')?.focus()
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', esc)
    }
  }, [menu])

  // Drag the top edge to make the drawer taller or shorter
  const onDrag = (e: React.PointerEvent): void => {
    e.preventDefault()
    const startY = e.clientY
    const startH = height
    const area =
      (e.currentTarget.closest('.canvas-area') as HTMLElement | null)?.clientHeight ?? 800
    const max = Math.max(200, area - 80)
    const move = (ev: PointerEvent): void => {
      setHeight(Math.min(max, Math.max(140, startH + startY - ev.clientY)))
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const onResizeKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowUp') setHeight(Math.min(900, height + 30))
    if (e.key === 'ArrowDown') setHeight(Math.max(140, height - 30))
  }

  const name = folder ? folder.split(/[\\/]/).filter(Boolean).pop() : null

  return (
    <section
      className={`term-drawer${expanded ? '' : ' is-compact'}`}
      aria-label="Terminal"
      style={expanded ? { height } : undefined}
    >
      {expanded && (
        <div
          className="term-grip"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Terminal height"
          tabIndex={0}
          onPointerDown={onDrag}
          onKeyDown={onResizeKey}
        />
      )}
      <header className="term-head">
        {!tabs.length && !expanded && (
          <button className="term-open-bar" onClick={() => setTerminalOpen(true)}>
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
              <path d="M4.75 6.25 7 8.25l-2.25 2M8.5 10.5h3" />
            </svg>
            Terminal
          </button>
        )}
        <div className="term-tabs" role="tablist" aria-label="Terminals">
          {tabs.map((t) => (
            <div key={t.id} className={`term-tab${t.id === shown ? ' is-on' : ''}`}>
              <button
                role="tab"
                aria-selected={t.id === shown}
                aria-controls={`term-${t.id}`}
                className="term-tab-name"
                onClick={() => {
                  setActive(t.id)
                  setTerminalOpen(true)
                }}
                title={t.running ? t.label : `${t.label} (ended)`}
              >
                <span className={`term-dot${t.running ? ' is-on' : ''}`} aria-hidden="true" />
                {t.label}
              </button>
              <button
                className="term-tab-x"
                onClick={() => void close(t.id)}
                aria-label={`Close ${t.label}`}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <path
                    d="M2.5 2.5l5 5M7.5 2.5l-5 5"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          ))}
        </div>
        {folder && (
          <div className="term-new" ref={menuBox}>
            <button
              className="term-new-plus"
              onClick={() => {
                setTerminalOpen(true)
                void open()
              }}
              aria-label="New terminal"
              data-tip="New terminal"
            >
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <path
                  d="M6 2v8M2 6h8"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
            {shells.length > 1 && (
              <button
                className="term-new-pick"
                onClick={() => setMenu((m) => !m)}
                aria-haspopup="menu"
                aria-expanded={menu}
                aria-label="Choose a shell"
                data-tip="Choose a shell"
              >
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <path
                    d="M2.5 4 5 6.5 7.5 4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            )}
            {menu && (
              <div className="term-menu" role="menu">
                {shells.map((s) => (
                  <button
                    key={s.id}
                    role="menuitem"
                    onClick={() => {
                      setTerminalOpen(true)
                      void open(s.id)
                    }}
                  >
                    {s.label}
                    {s.default && <small>default</small>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <span className="term-where">{name ? `in ${name}` : ''}</span>
        <button
          className="icon-btn term-close"
          onClick={toggleTerminal}
          aria-label={expanded ? 'Make the terminal small' : 'Open the terminal'}
          aria-expanded={expanded}
          data-tip={expanded ? 'Make small (Ctrl+`)' : 'Open (Ctrl+`)'}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path
              d={expanded ? 'M3 4.5 6 7.5 9 4.5' : 'M3 7.5 6 4.5 9 7.5'}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </header>
      {problem && (
        <p className="term-problem" role="alert">
          {problem}
        </p>
      )}
      <div className="term-body">
        {!folder ? (
          <p className="term-empty">
            Open a project to use the terminal. It starts in the project’s folder.
          </p>
        ) : (
          tabs.map((t) => (
            <Screen
              key={t.id}
              tab={t}
              active={expanded && t.id === shown}
              onReady={onReady}
              onRestart={(id) => void restart(id)}
            />
          ))
        )}
        {folder && loaded && !tabs.length && !problem && (
          <div className="term-empty">
            <p>No terminal open for this project.</p>
            <button className="chip-btn" onClick={() => void open()}>
              Open a terminal
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
