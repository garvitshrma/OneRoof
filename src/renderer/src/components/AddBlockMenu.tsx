import { useEffect, useRef } from 'react'
import { BLOCK_LABEL, BLOCK_TYPES, type BlockType } from '../commands'
import { DeployIcon, FolderIcon, KeyIcon, RepoIcon, ServerIcon } from '../nodes/icons'

const ICON: Record<BlockType, () => React.JSX.Element> = {
  code: () => <FolderIcon />,
  github: () => <RepoIcon />,
  vercel: () => <DeployIcon />,
  render: () => <ServerIcon />,
  secrets: () => <KeyIcon />
}

// Slots for blocks we haven't built yet, shown so people know what's coming
const UPCOMING = [
  { name: 'Supabase', blurb: 'Database and auth' },
  { name: 'Domain', blurb: 'Your own web address' },
  { name: 'Google sign-in', blurb: 'Login with Google' }
]

const BLURB: Record<BlockType, string> = {
  code: 'A project folder on this computer',
  github: 'Push the code to a GitHub repo',
  vercel: 'Put the repo online',
  render: 'Run a backend from the repo (free plan)',
  secrets: 'Keys from your .env, synced to Vercel or Render'
}

type Props = {
  x: number
  y: number
  onPick: (type: BlockType) => void
  onClose: () => void
}

export default function AddBlockMenu({ x, y, onPick, onClose }: Props): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)

  // Close on Escape or a click anywhere else
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    const onDown = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    ref.current?.querySelector('button')?.focus()
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
    }
  }, [onClose])

  // Keep the menu inside the window
  const left = Math.min(x, window.innerWidth - 268)
  const top = Math.max(8, Math.min(y, window.innerHeight - 470))

  return (
    <div ref={ref} className="add-menu" style={{ left, top }} role="menu" aria-label="Add a block">
      {BLOCK_TYPES.map((type) => (
        <button
          key={type}
          role="menuitem"
          className={`add-menu-item add-menu-item--${type}`}
          onClick={() => onPick(type)}
        >
          <span className="add-menu-icon">{ICON[type]()}</span>
          <span className="add-menu-text">
            <strong>{BLOCK_LABEL[type]}</strong>
            <span>{BLURB[type]}</span>
          </span>
        </button>
      ))}
      <div className="add-menu-sep">Coming soon</div>
      {UPCOMING.map((u) => (
        <div key={u.name} className="add-menu-item is-soon" aria-disabled="true">
          <span className="add-menu-icon" />
          <span className="add-menu-text">
            <strong>{u.name}</strong>
            <span>{u.blurb}</span>
          </span>
        </div>
      ))}
    </div>
  )
}
