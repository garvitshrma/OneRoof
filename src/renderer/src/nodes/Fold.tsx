import { useState, type ReactNode } from 'react'
import { recall, remember } from '../stores/remember'

// A block's settings, folded away once the block is set up: the block shows
// where things stand and its one button; the fields are a click away.
export default function Fold({
  id,
  label = 'Settings',
  children
}: {
  id: string
  label?: string
  children: ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(() => recall<boolean>(`fold:${id}`) ?? false)
  return (
    <div className={`fold${open ? ' is-open' : ''}`}>
      <button
        className="nodrag fold-toggle"
        aria-expanded={open}
        onClick={() => setOpen(remember(`fold:${id}`, !open))}
      >
        {open ? `Hide ${label.toLowerCase()}` : label}
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path
            d={open ? 'M2.5 6 5 3.5 7.5 6' : 'M2.5 4 5 6.5 7.5 4'}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {open && <div className="fold-body">{children}</div>}
    </div>
  )
}
