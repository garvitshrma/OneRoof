import { useSyncExternalStore } from 'react'
import type { Edge, Node } from '@xyflow/react'
import * as cmd from '../commands'
import { MODES, setOpen, useAi } from '../stores/ai'
import Logo from './Logo'
import { useRuns } from '../stores/runs'
import {
  ActivityIcon,
  CanvasIcon,
  GearIcon,
  PlugIcon,
  PlusIcon,
  ProjectsIcon,
  RedoIcon,
  SparkIcon,
  TemplatesIcon,
  UndoIcon
} from './shellIcons'

export type PanelId = 'projects' | 'activity' | 'templates' | 'connections' | 'settings'

const TOP: Array<{ id: PanelId | null; label: string; Icon: () => React.JSX.Element }> = [
  { id: null, label: 'Canvas', Icon: () => <CanvasIcon /> },
  { id: 'projects', label: 'Projects', Icon: () => <ProjectsIcon /> },
  { id: 'activity', label: 'Activity', Icon: () => <ActivityIcon /> },
  { id: 'templates', label: 'Templates', Icon: () => <TemplatesIcon /> }
]
const BOTTOM: typeof TOP = [
  { id: 'connections', label: 'Connections', Icon: () => <PlugIcon /> },
  { id: 'settings', label: 'Settings', Icon: () => <GearIcon /> }
]

export function Rail({
  active,
  onPick
}: {
  active: PanelId | null
  onPick: (id: PanelId | null) => void
}): React.JSX.Element {
  const item = ({ id, label, Icon }: (typeof TOP)[number]): React.JSX.Element => (
    <button
      key={label}
      className={`rail-btn${active === id ? ' is-active' : ''}`}
      onClick={() => onPick(active === id ? null : id)}
      aria-label={label}
      aria-pressed={active === id}
      data-tip={label}
    >
      <Icon />
    </button>
  )
  return (
    <nav className="rail" aria-label="oneroof">
      <div className="rail-mark" title="oneroof">
        <Logo size={34} />
      </div>
      {TOP.map(item)}
      <div className="rail-spacer" />
      {BOTTOM.map(item)}
    </nav>
  )
}

export type SaveState = 'saved' | 'saving' | 'error'

export function TopBar({
  saveState,
  menuOpen,
  onAddClick,
  onToast
}: {
  saveState: SaveState
  menuOpen: boolean
  onAddClick: (anchor: DOMRect) => void
  onToast: (text: string, error?: boolean) => void
}): React.JSX.Element {
  useSyncExternalStore(cmd.subscribe, cmd.historyVersion)
  const aiOpen = useAi((s) => s.open)
  const saveText = { saved: 'Saved', saving: 'Saving…', error: "Couldn't save" }[saveState]

  return (
    <header className="topbar">
      <div className="topbar-title">
        <h1>My canvas</h1>
        <span className={`save-state save-state--${saveState}`}>{saveText}</span>
      </div>
      <div className="topbar-actions">
        <button
          className="icon-btn"
          aria-label="Undo"
          data-tip="Undo (Ctrl+Z)"
          disabled={!cmd.canUndo()}
          onClick={() => {
            const label = cmd.undo()
            if (label) onToast(`Undid: ${label}`)
          }}
        >
          <UndoIcon />
        </button>
        <button
          className="icon-btn"
          aria-label="Redo"
          data-tip="Redo (Ctrl+Shift+Z)"
          disabled={!cmd.canRedo()}
          onClick={() =>
            cmd
              .redo()
              .then((label) => label && onToast(`Redid: ${label}`))
              .catch((err: Error) => onToast(err.message, true))
          }
        >
          <RedoIcon />
        </button>
        <span className="topbar-sep" aria-hidden="true" />
        <button
          className="bar-btn"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => onAddClick(e.currentTarget.getBoundingClientRect())}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
        >
          <PlusIcon /> Add block
        </button>
        <button
          className={`bar-btn bar-btn--ai${aiOpen ? ' is-on' : ''}`}
          onClick={() => setOpen(!aiOpen)}
          aria-pressed={aiOpen}
          data-tip="Ctrl+K"
        >
          <SparkIcon /> AI
        </button>
      </div>
    </header>
  )
}

export function StatusBar({ nodes, edges }: { nodes: Node[]; edges: Edge[] }): React.JSX.Element {
  const working = useRuns(
    (s) => Object.values(s.runs).filter((r) => r?.status === 'running').length
  )
  const mode = useAi((s) => s.mode)
  const n = nodes.length
  const e = edges.length
  return (
    <footer className="statusbar">
      <span>
        {n} block{n === 1 ? '' : 's'}, {e} line{e === 1 ? '' : 's'}
      </span>
      {working > 0 && <span className="status-working">{working} working</span>}
      <span className="statusbar-right">AI mode: {MODES.find((m) => m.id === mode)?.label}</span>
    </footer>
  )
}
