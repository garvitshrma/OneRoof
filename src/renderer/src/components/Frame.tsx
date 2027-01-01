import { useSyncExternalStore } from 'react'
import type { Edge, Node } from '@xyflow/react'
import * as cmd from '../commands'
import { MODES, setOpen, useAi } from '../stores/ai'
import Logo from './Logo'
import type { ProjectsApi } from '../App'
import { useRuns } from '../stores/runs'
import { setClaudeOpen, useClaude } from '../stores/claude'
import { setChangesOpen, useChanges } from '../stores/changes'
import { toggleTerminal, useTerminal } from '../stores/terminal'
import {
  ActivityIcon,
  CanvasIcon,
  ChangesIcon,
  ClaudeIcon,
  GearIcon,
  PlusIcon,
  ProjectsIcon,
  RedoIcon,
  ChatIcon,
  TemplatesIcon,
  TerminalIcon,
  UndoIcon
} from './shellIcons'

export type PanelId = 'projects' | 'activity' | 'templates' | 'settings'

const TOP: Array<{ id: PanelId | null; label: string; Icon: () => React.JSX.Element }> = [
  { id: null, label: 'Canvas', Icon: () => <CanvasIcon /> },
  { id: 'projects', label: 'Projects', Icon: () => <ProjectsIcon /> },
  { id: 'activity', label: 'Activity', Icon: () => <ActivityIcon /> },
  { id: 'templates', label: 'Templates', Icon: () => <TemplatesIcon /> }
]
// Accounts live in Settings now (Settings → Accounts)
const BOTTOM: typeof TOP = [
  { id: 'settings', label: 'Settings (Ctrl+,)', Icon: () => <GearIcon /> }
]

export function Rail({
  active,
  onPick
}: {
  active: PanelId | null
  onPick: (id: PanelId | null) => void
}): React.JSX.Element {
  const terminalOpen = useTerminal((s) => s.open)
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
      {/* Down here, next to where the terminal opens */}
      <button
        className={`rail-btn${terminalOpen ? ' is-active' : ''}`}
        onClick={toggleTerminal}
        aria-label="Terminal"
        aria-pressed={terminalOpen}
        data-tip="Terminal (Ctrl+`)"
      >
        <TerminalIcon />
      </button>
      {BOTTOM.map(item)}
    </nav>
  )
}

export type SaveState = 'saved' | 'saving' | 'error'

export function TopBar({
  saveState,
  menuOpen,
  onAddClick,
  onToast,
  projects
}: {
  saveState: SaveState
  menuOpen: boolean
  onAddClick: (anchor: DOMRect) => void
  onToast: (text: string, error?: boolean) => void
  projects: ProjectsApi
}): React.JSX.Element {
  useSyncExternalStore(cmd.subscribe, cmd.historyVersion)
  const aiOpen = useAi((s) => s.open)
  const claudeOpen = useClaude((s) => s.open)
  const changesOpen = useChanges((s) => s.open)
  const saveText = { saved: 'Saved', saving: 'Saving…', error: "Couldn't save" }[saveState]

  return (
    <header className="topbar">
      <div className="tabs" role="tablist" aria-label="Projects">
        {projects.open.map((id) => {
          const item = projects.items.find((i) => i.id === id)
          const on = id === projects.active
          return (
            <div key={id} className={`tab${on ? ' is-active' : ''}`}>
              <button
                className="tab-main"
                role="tab"
                aria-selected={on}
                onClick={() => projects.switchTo(id)}
                title={item?.name}
              >
                <span className="tab-name">{item?.name ?? 'Project'}</span>
                {on && saveState !== 'saved' && (
                  <span className={`tab-save save-state--${saveState}`}>{saveText}</span>
                )}
              </button>
              {projects.open.length > 1 && (
                <button
                  className="tab-close"
                  aria-label={`Close ${item?.name ?? 'project'}`}
                  onClick={() => projects.close(id)}
                >
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                    <path
                      d="M2 2l6 6m0-6-6 6"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              )}
            </div>
          )
        })}
        <button
          className="tab-new"
          aria-label="Put a new folder online"
          data-tip="New project"
          onClick={() => projects.newProject()}
        >
          <PlusIcon />
        </button>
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
          className="icon-btn"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => onAddClick(e.currentTarget.getBoundingClientRect())}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label="Add block"
          data-tip="Add block"
        >
          <PlusIcon />
        </button>
        <button
          className={`icon-btn${changesOpen ? ' is-on' : ''}`}
          onClick={() => {
            if (!changesOpen) {
              setOpen(false) // one side panel at a time
              setClaudeOpen(false)
            }
            setChangesOpen(!changesOpen)
          }}
          aria-pressed={changesOpen}
          aria-label="Changes"
          data-tip="Changes since your last save (Ctrl+Shift+G)"
        >
          <ChangesIcon />
        </button>
        <button
          className={`icon-btn${claudeOpen ? ' is-on' : ''}`}
          onClick={() => {
            if (!claudeOpen) {
              setOpen(false) // one side panel at a time
              setChangesOpen(false)
            }
            setClaudeOpen(!claudeOpen)
          }}
          aria-pressed={claudeOpen}
          aria-label="Claude"
          data-tip="Claude: your Claude Code, with eyes on the preview"
        >
          <ClaudeIcon />
        </button>
        <button
          className={`icon-btn${aiOpen ? ' is-on' : ''}`}
          onClick={() => setOpen(!aiOpen)}
          aria-pressed={aiOpen}
          aria-label="AI chat"
          data-tip="AI chat (Ctrl+K)"
        >
          <ChatIcon />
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
