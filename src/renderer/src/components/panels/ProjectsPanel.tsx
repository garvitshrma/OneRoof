import { useState } from 'react'
import type { ProjectsApi } from '../../App'
import Panel from './Panel'
import { confirmDialog } from '../confirm'

const ago = (t: number): string => {
  const m = Math.round((Date.now() - t) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return `${d} day${d === 1 ? '' : 's'} ago`
}

// Every project canvas, with search. Opening one adds it to the tabs.
export default function ProjectsPanel({
  onClose,
  projects,
  onPick
}: {
  onClose: () => void
  projects: ProjectsApi
  onPick: () => void
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const q = query.trim().toLowerCase()
  const shown = [...projects.items]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((i) => !q || i.name.toLowerCase().includes(q))

  return (
    <Panel title="Projects" onClose={onClose}>
      <button className="btn btn--primary" onClick={() => projects.newProject()}>
        Put a new folder online
      </button>
      {projects.items.length > 4 && (
        <input
          className="panel-search"
          placeholder="Search projects"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <ul className="project-list">
        {shown.map((p) => {
          const current = p.id === projects.active
          const online = (p.summary ?? []).some((s) => s.status === 'online')
          return (
            <li key={p.id} className={`project-item${current ? ' is-current' : ''}`}>
              {renaming?.id === p.id ? (
                <form
                  className="project-rename"
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (renaming.name.trim()) projects.rename(p.id, renaming.name)
                    setRenaming(null)
                  }}
                >
                  <input
                    autoFocus
                    value={renaming.name}
                    maxLength={80}
                    onChange={(e) => setRenaming({ id: p.id, name: e.target.value })}
                    onBlur={() => setRenaming(null)}
                  />
                </form>
              ) : (
                <button
                  className="project-open"
                  onClick={() => {
                    projects.switchTo(p.id)
                    onPick()
                  }}
                >
                  <strong>{p.name}</strong>
                  <span>
                    {current ? 'Open now' : `Edited ${ago(p.updatedAt)}`}
                    {online ? ' · Online' : ''}
                  </span>
                </button>
              )}
              <div className="project-actions">
                <button
                  className="btn-link"
                  onClick={() => setRenaming({ id: p.id, name: p.name })}
                  aria-label={`Rename ${p.name}`}
                >
                  Rename
                </button>
                <button
                  className="btn-link project-delete"
                  aria-label={`Delete ${p.name}`}
                  onClick={() => {
                    void confirmDialog({
                      title: `Delete “${p.name}”?`,
                      body: 'This only removes the canvas from oneroof. Your folder, GitHub repo and live sites stay as they are.',
                      confirmLabel: 'Delete canvas',
                      danger: true
                    }).then((yes) => yes && projects.remove(p.id))
                  }}
                >
                  Delete
                </button>
              </div>
            </li>
          )
        })}
        {shown.length === 0 && <li className="hint">No project matches “{query}”.</li>}
      </ul>
    </Panel>
  )
}
