import { useEffect, useState } from 'react'
import { setOpen } from '../../stores/ai'
import { setThemeChoice, themeChoice, type ThemeChoice } from '../../theme'
import Panel, { Soon } from './Panel'
import AiEditorsSettings from './AiEditorsSettings'
import { confirmDialog } from '../confirm'

// Turn a key press into an Electron shortcut, like "CommandOrControl+Shift+K"
function toAccelerator(e: KeyboardEvent): string | null {
  const key = e.key
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return null
  const mods: string[] = []
  if (e.ctrlKey || e.metaKey) mods.push('CommandOrControl')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  if (mods.length === 0 || (mods.length === 1 && mods[0] === 'Shift')) return null
  const named: Record<string, string> = {
    ' ': 'Space',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right'
  }
  const k = named[key] ?? (key.length === 1 ? key.toUpperCase() : key)
  return [...mods, k].join('+')
}

// Start fresh: see oneroof as a new user does. Everything goes into a backup
// (nothing is deleted) and can be brought back from here.
function FreshStartRow(): React.JSX.Element {
  const [info, setInfo] = useState<{
    canRestore: boolean
    since?: number | null
    packaged?: boolean
  } | null>(null)
  useEffect(() => {
    window.oneroof.app
      .resetInfo()
      .then(setInfo)
      .catch(() => setInfo({ canRestore: false }))
  }, [])

  // The development copy can't restart itself: it closes, and npm run dev starts it again
  const then = info?.packaged === false ? ' oneroof closes now: run npm run dev again.' : ''

  async function fresh(): Promise<void> {
    const yes = await confirmDialog({
      title: 'Start oneroof fresh?',
      body:
        'oneroof restarts as if it was just installed: signed out, no projects, first-run setup. Nothing is deleted. Your projects, sign-ins and settings go into a backup, and you can bring them back here.' +
        then,
      confirmLabel: 'Start fresh'
    })
    if (yes) await window.oneroof.app.reset()
  }
  async function restore(): Promise<void> {
    const yes = await confirmDialog({
      title: 'Bring back your setup?',
      body:
        'oneroof restarts with the projects, sign-ins and settings you had before starting fresh. Anything made since is kept in a backup.' +
        then,
      confirmLabel: 'Bring it back'
    })
    if (yes) await window.oneroof.app.restore()
  }

  const since =
    info?.since != null
      ? new Date(info.since).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
      : null
  return (
    <div className="settings-row">
      <div>
        <strong>Start fresh</strong>
        <span>
          See oneroof the way a new user does. Everything is kept in a backup.
          {info?.canRestore && since && ` Last backup: ${since}.`}
        </span>
      </div>
      <div className="settings-actions">
        {info?.canRestore && (
          <button className="btn btn--secondary" onClick={() => void restore()}>
            Bring back my setup
          </button>
        )}
        <button className="btn btn--secondary" onClick={() => void fresh()}>
          Start fresh
        </button>
      </div>
    </div>
  )
}

// oneroof as co-author on commits whose note it wrote
function CreditRow(): React.JSX.Element {
  const [on, setOn] = useState(true)
  useEffect(() => {
    window.oneroof.github.getCredit().then(setOn)
  }, [])
  return (
    <div className="settings-row">
      <div>
        <strong>Credit oneroof in my commits</strong>
        <span>
          When oneroof writes the note, GitHub shows it as co-author beside you. Notes you type are
          yours alone.
        </span>
      </div>
      <button
        className={`switch${on ? ' is-on' : ''}`}
        role="switch"
        aria-checked={on}
        aria-label="Credit oneroof in my commits"
        onClick={() => window.oneroof.github.setCredit(!on).then(setOn)}
      >
        <i />
      </button>
    </div>
  )
}

function ThemeRow(): React.JSX.Element {
  const [choice, setChoice] = useState<ThemeChoice>(themeChoice)
  const pick = (c: ThemeChoice): void => {
    setChoice(c)
    setThemeChoice(c)
  }
  return (
    <div className="settings-row settings-row--stack">
      <div>
        <strong>Theme</strong>
        <span>The quick tab stays dark either way.</span>
      </div>
      <div className="segmented" role="radiogroup" aria-label="Theme">
        {(
          [
            ['dark', 'Dark'],
            ['light', 'Light'],
            ['system', 'Match Windows']
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            role="radio"
            aria-checked={choice === id}
            className={choice === id ? 'is-active' : ''}
            onClick={() => pick(id)}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}

function QuickSettings(): React.JSX.Element {
  const [s, setS] = useState<{
    shortcut: string
    label: string
    pill: boolean
    sound: boolean
  } | null>(null)
  const [listening, setListening] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    window.oneroof.quick.getSettings().then(setS)
  }, [])

  useEffect(() => {
    if (!listening) return
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setListening(false)
        return
      }
      const acc = toAccelerator(e)
      if (!acc) return
      setListening(false)
      window.oneroof.quick
        .setSettings({ shortcut: acc })
        .then((next) => {
          setS(next)
          setError(null)
        })
        .catch((err: Error) =>
          setError(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
        )
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [listening])

  if (!s) return <></>
  return (
    <>
      <div className="settings-row">
        <div>
          <strong>Quick tab shortcut</strong>
          <span>Opens the quick tab from any app.</span>
        </div>
        <button className="btn btn--secondary" onClick={() => setListening(!listening)}>
          {listening ? 'Press keys…' : s.label}
        </button>
      </div>
      {error && <div className="message message--error">{error}</div>}
      <div className="settings-row">
        <div>
          <strong>Hover pill</strong>
          <span>
            A thin bar at the top of your screen. Rest the mouse on it to open the quick tab.
          </span>
        </div>
        <button
          className={`switch${s.pill ? ' is-on' : ''}`}
          role="switch"
          aria-checked={s.pill}
          aria-label="Hover pill"
          onClick={() => window.oneroof.quick.setSettings({ pill: !s.pill }).then(setS)}
        >
          <i />
        </button>
      </div>
      <div className="settings-row">
        <div>
          <strong>Hover sound</strong>
          <span>A soft blub when your mouse finds the pill.</span>
        </div>
        <button
          className={`switch${s.sound ? ' is-on' : ''}`}
          role="switch"
          aria-checked={s.sound}
          aria-label="Hover sound"
          onClick={() => window.oneroof.quick.setSettings({ sound: !s.sound }).then(setS)}
        >
          <i />
        </button>
      </div>
    </>
  )
}

export default function SettingsPanel({ onClose }: { onClose: () => void }): React.JSX.Element {
  return (
    <Panel title="Settings" onClose={onClose}>
      <QuickSettings />
      <AiEditorsSettings />
      <div className="settings-row">
        <div>
          <strong>AI</strong>
          <span>Provider, key and model live in the chat&apos;s ⚙ for now.</span>
        </div>
        <button className="btn btn--secondary" onClick={() => setOpen(true)}>
          Open AI
        </button>
      </div>
      <CreditRow />
      <ThemeRow />
      <FreshStartRow />
      <Soon title="Updates">Check for new versions of oneroof and install them in one click.</Soon>
    </Panel>
  )
}
