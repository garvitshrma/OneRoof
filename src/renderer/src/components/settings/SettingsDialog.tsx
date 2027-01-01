import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CloseIcon,
  CodeIcon,
  CommitIcon,
  DownloadIcon,
  PaletteIcon,
  SearchIcon,
  SlidersIcon,
  SparkIcon,
  UserIcon
} from '../shellIcons'
import { AiSettings, type AiSettingsData } from '../AiDock'
import AccountsSection from './AccountsSection'
import AiEditorsSettings from './AiEditorsSettings'
import { openFeedback } from '../../stores/feedback'
import {
  CountMeRow,
  CreditRow,
  FreshStartRow,
  QuickSettings,
  TerminalBarRow,
  ThemeRow,
  UpdatesRow
} from './rows'

// Settings: a window over the app, sections on the left, their rows on the right.
// Open it from the gear in the rail, or with Ctrl+, (like most apps).

function AiSection(): React.JSX.Element {
  const [settings, setSettings] = useState<AiSettingsData | null>(null)
  const load = async (): Promise<void> => setSettings(await window.oneroof.ai.getSettings())
  useEffect(() => {
    window.oneroof.ai.getSettings().then(setSettings)
  }, [])
  return (
    <>
      <p className="settings-intro">
        The AI chat and planner use your own key. Commit notes work without one: oneroof writes them
        for you.
      </p>
      {settings ? (
        <AiSettings settings={settings} onChange={load} />
      ) : (
        <p className="hint">Loading…</p>
      )}
    </>
  )
}

// Closing oneroof's window keeps it in the tray, so the quick tab still opens.
// This (or Ctrl+Q, or the tray icon) closes it for real.
function QuitRow(): React.JSX.Element {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <strong>Quit oneroof</strong>
        <span>
          Closing the window keeps oneroof running in the tray, so the quick tab still opens. This
          closes it completely. Shortcut: Ctrl+Q.
        </span>
      </div>
      <button className="btn btn--secondary" onClick={() => window.oneroof.quick.quit()}>
        Quit
      </button>
    </div>
  )
}

type Section = {
  id: string
  title: string
  Icon: (p: { size?: number }) => React.JSX.Element
  keywords: string // what people might search for
  body: () => React.JSX.Element
}

// Groups are separated by a line in the list
const GROUPS: Section[][] = [
  [
    {
      id: 'general',
      title: 'General',
      Icon: SlidersIcon,
      keywords:
        'quick tab shortcut keyboard hover pill sound blub quit close exit tray count usage privacy anonymous terminal shell powershell bar',
      body: () => (
        <>
          <QuickSettings />
          <TerminalBarRow />
          <CountMeRow />
          <QuitRow />
        </>
      )
    },
    {
      id: 'appearance',
      title: 'Appearance',
      Icon: PaletteIcon,
      keywords: 'theme dark light colours colors windows',
      body: () => <ThemeRow />
    }
  ],
  [
    {
      id: 'accounts',
      title: 'Accounts',
      Icon: UserIcon,
      keywords: 'github vercel render sign in sign out connections login',
      body: () => <AccountsSection />
    },
    {
      id: 'ai',
      title: 'AI',
      Icon: SparkIcon,
      keywords: 'key api groq openai openrouter model provider chat planner',
      body: () => <AiSection />
    },
    {
      id: 'editors',
      title: 'AI editors',
      Icon: CodeIcon,
      keywords: 'claude cursor claude code mcp connect editor',
      body: () => <AiEditorsSettings />
    }
  ],
  [
    {
      id: 'saving',
      title: 'Saving',
      Icon: CommitIcon,
      keywords: 'commit note message github credit co-author contributor',
      body: () => <CreditRow />
    },
    {
      id: 'updates',
      title: 'Updates',
      Icon: DownloadIcon,
      keywords: 'version update new restart start fresh reset backup restore',
      body: () => (
        <>
          <UpdatesRow />
          <FreshStartRow />
        </>
      )
    }
  ]
]

// Reopening Settings goes back to the section you were in
const LAST = 'oneroof.settings.section'
function lastSection(): string {
  try {
    return sessionStorage.getItem(LAST) ?? 'general'
  } catch {
    return 'general'
  }
}

function matches(s: Section, query: string): boolean {
  const hay = `${s.title} ${s.keywords}`.toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => hay.includes(word))
}

export default function SettingsDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [active, setActive] = useState(lastSection)
  const [query, setQuery] = useState('')
  const [appVersion, setAppVersion] = useState('')
  const searchBox = useRef<HTMLInputElement>(null)

  useEffect(() => {
    searchBox.current?.focus()
    window.oneroof.updates.get().then((u) => setAppVersion(u.appVersion))
  }, [])

  // Esc closes, unless a confirm dialog on top of Settings is open
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || document.querySelector('.confirm-backdrop, .fb-overlay')) return
      if (query) setQuery('')
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, query])

  const groups = useMemo(
    () => GROUPS.map((g) => g.filter((s) => matches(s, query))).filter((g) => g.length > 0),
    [query]
  )
  const visible = groups.flat()
  // While searching, show the first match if the open section doesn't match
  const shown = visible.find((s) => s.id === active) ?? visible[0] ?? null

  function pick(id: string): void {
    try {
      sessionStorage.setItem(LAST, id)
    } catch {
      // storage unavailable: Settings just opens on General next time
    }
    setActive(id)
  }

  return (
    <div
      className="settings-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="settings-dialog" role="dialog" aria-modal="true" aria-label="Settings">
        <header className="settings-dialog-head">
          <h2>Settings</h2>
          <button className="settings-close" onClick={onClose} aria-label="Close settings">
            <CloseIcon />
          </button>
        </header>

        <div className="settings-dialog-main">
          <nav className="settings-nav" aria-label="Settings sections">
            <label className="settings-search">
              <SearchIcon />
              <input
                ref={searchBox}
                placeholder="Search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && visible[0]) pick(visible[0].id)
                }}
              />
            </label>

            <div className="settings-nav-list">
              {groups.map((group, i) => (
                <div key={i} className="settings-nav-group">
                  {group.map((s) => (
                    <button
                      key={s.id}
                      className={`settings-nav-item${shown?.id === s.id ? ' is-active' : ''}`}
                      aria-current={shown?.id === s.id ? 'page' : undefined}
                      onClick={() => pick(s.id)}
                    >
                      <s.Icon size={17} />
                      {s.title}
                    </button>
                  ))}
                </div>
              ))}
              {visible.length === 0 && (
                <p className="settings-none">No settings match “{query}”.</p>
              )}
            </div>

            <div className="settings-nav-foot">
              {appVersion && <span>oneroof {appVersion}</span>}
              <span className="settings-nav-links">
                <button onClick={openFeedback}>Send feedback</button>
                <a href="https://oneroofs.vercel.app/docs" target="_blank" rel="noreferrer">
                  Help ↗
                </a>
              </span>
            </div>
          </nav>

          <section className="settings-page" aria-label={shown?.title ?? 'Settings'}>
            {shown && (
              <>
                <h3>{shown.title}</h3>
                <div className="settings-page-body">{shown.body()}</div>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
