import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProjectsApi } from '../../App'
import Panel from './Panel'
import { confirmDialog } from '../confirm'

// What a project is, from its folder (the same scan the setup uses), as a small icon
type Kind = {
  id: 'desktop' | 'mobile' | 'game' | 'fullstack' | 'website' | 'backend' | 'code'
  label: string
}
type Scan = Awaited<ReturnType<typeof window.oneroof.project.scan>>

function kindOf(scan: Scan): Kind {
  const app = scan.appKind ?? ''
  if (/desktop/i.test(app))
    return { id: 'desktop', label: app.replace(/^\w/, (c) => c.toUpperCase()) }
  if (/mobile|flutter/i.test(app))
    return { id: 'mobile', label: app.replace(/^\w/, (c) => c.toUpperCase()) }
  if (/unity/i.test(app)) return { id: 'game', label: 'Unity game' }
  if (scan.website && scan.backend) return { id: 'fullstack', label: 'Website and backend' }
  if (scan.website) return { id: 'website', label: `Website (${scan.website.framework})` }
  if (scan.backend) return { id: 'backend', label: `Backend (${scan.backend.framework})` }
  return { id: 'code', label: 'Code, kept on GitHub' }
}

const KIND_ICON: Record<Kind['id'], React.JSX.Element> = {
  desktop: <path d="M2 3.25h12v8H2zM6 14.25h4M8 11.25v3" />,
  mobile: (
    <path d="M5.5 1.75h5a1 1 0 0 1 1 1v10.5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1V2.75a1 1 0 0 1 1-1zM7.25 12.25h1.5" />
  ),
  game: (
    <path d="M4.5 5h7a3 3 0 0 1 2.9 3.8l-.7 2.5a1.6 1.6 0 0 1-2.8.5L9.6 10.5H6.4l-1.3 1.3a1.6 1.6 0 0 1-2.8-.5l-.7-2.5A3 3 0 0 1 4.5 5zM5 7.25v2M4 8.25h2M11 8.25h.01" />
  ),
  fullstack: <path d="M8 2 14 5 8 8 2 5zM2 8l6 3 6-3M2 11l6 3 6-3" />,
  website: (
    <path d="M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM2 8h12M8 2c2.2 2.4 2.2 9.6 0 12M8 2c-2.2 2.4-2.2 9.6 0 12" />
  ),
  backend: (
    <path d="M3 2.5h10a.5.5 0 0 1 .5.5v3.5a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5zM3 9h10a.5.5 0 0 1 .5.5V13a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V9.5A.5.5 0 0 1 3 9zM5 4.75h.01M5 11.25h.01" />
  ),
  code: (
    <path d="M4.5 2v12M4.5 14a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM11.5 7a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM11.5 7c0 3-7 2.5-7 4" />
  )
}

// Scans are cached for as long as oneroof is open: a folder's kind rarely changes
const scans = new Map<string, Kind | null>()

// The ⋯ menu on a project: Open, Rename, Delete
function ProjectMenu({
  name,
  onOpen,
  onRename,
  onDelete,
  onClose
}: {
  name: string
  onOpen: () => void
  onRename: () => void
  onDelete: () => void
  onClose: () => void
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector('button')?.focus()
    const out = (e: PointerEvent): void => {
      if (
        !ref.current?.contains(e.target as Node) &&
        !(e.target as HTMLElement).closest?.('.project-more')
      )
        onClose()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
      // Arrow keys move through the items, like a real menu
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const items = [...(ref.current?.querySelectorAll('button') ?? [])]
        const i = items.indexOf(document.activeElement as HTMLButtonElement)
        items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
      }
    }
    document.addEventListener('pointerdown', out)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', out)
      document.removeEventListener('keydown', key)
    }
  }, [onClose])
  const item = (label: string, act: () => void, danger = false): React.JSX.Element => (
    <button
      role="menuitem"
      className={`project-menu-item${danger ? ' is-danger' : ''}`}
      onClick={() => {
        onClose()
        act()
      }}
    >
      {label}
    </button>
  )
  return (
    <div className="project-menu" role="menu" aria-label={`${name}: more`} ref={ref}>
      {item('Open', onOpen)}
      {item('Rename', onRename)}
      <hr />
      {item('Delete', onDelete, true)}
    </div>
  )
}

// Every project canvas, by name, with search. Opening one adds it to the tabs.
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
  const [menu, setMenu] = useState<string | null>(null) // the project whose ⋯ menu is open
  const closeMenu = useCallback(() => setMenu(null), [])
  const [kinds, setKinds] = useState<Record<string, Kind | null>>(() => Object.fromEntries(scans))

  // Find out what each project is, from its folder
  const folders = projects.items
    .map(
      (p) =>
        (p.summary as Array<{ folderPath?: string }> | undefined)?.find((s) => s.folderPath)
          ?.folderPath
    )
    .filter((f): f is string => !!f && !scans.has(f))
  const missing = folders.join('|')
  useEffect(() => {
    if (!missing) return
    for (const folder of missing.split('|')) {
      window.oneroof.project
        .scan(folder)
        .then((scan) => kindOf(scan))
        .catch(() => null)
        .then((kind) => {
          scans.set(folder, kind)
          setKinds((k) => ({ ...k, [folder]: kind }))
        })
    }
  }, [missing])
  const q = query.trim().toLowerCase()
  const shown = [...projects.items]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((i) => !q || i.name.toLowerCase().includes(q))

  const open = (id: string): void => {
    projects.switchTo(id)
    onPick()
  }
  const remove = (id: string, name: string): void => {
    void confirmDialog({
      title: `Delete “${name}”?`,
      body: 'This only removes the canvas from oneroof. Your folder, GitHub repo and live sites stay as they are.',
      confirmLabel: 'Delete canvas',
      danger: true
    }).then((yes) => yes && projects.remove(id))
  }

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
          const rows =
            (p.summary as Array<{ folderPath?: string; status?: string }> | undefined) ?? []
          const folder = rows.find((s) => s.folderPath)?.folderPath
          const kind = folder ? kinds[folder] : null
          const online = rows.some((s) => s.status === 'online')
          return (
            <li
              key={p.id}
              className={`project-item${current ? ' is-current' : ''}${menu === p.id ? ' is-menu' : ''}`}
            >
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
                    onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)}
                  />
                </form>
              ) : (
                <>
                  <button
                    className="project-open"
                    onClick={() => open(p.id)}
                    aria-current={current ? 'page' : undefined}
                    title={current ? `${p.name} (open now)` : p.name}
                  >
                    {p.name}
                  </button>
                  {kind && (
                    <span
                      className={`project-kind${online ? ' is-online' : ''}`}
                      title={online ? `${kind.label}, online` : kind.label}
                      aria-label={online ? `${kind.label}, online` : kind.label}
                    >
                      <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                        {KIND_ICON[kind.id]}
                      </svg>
                    </span>
                  )}
                  <button
                    className="project-more"
                    aria-label={`More for ${p.name}`}
                    aria-haspopup="menu"
                    aria-expanded={menu === p.id}
                    onClick={() => setMenu(menu === p.id ? null : p.id)}
                  >
                    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                      <circle cx="3.5" cy="8" r="1.4" fill="currentColor" />
                      <circle cx="8" cy="8" r="1.4" fill="currentColor" />
                      <circle cx="12.5" cy="8" r="1.4" fill="currentColor" />
                    </svg>
                  </button>
                  {menu === p.id && (
                    <ProjectMenu
                      name={p.name}
                      onOpen={() => open(p.id)}
                      onRename={() => setRenaming({ id: p.id, name: p.name })}
                      onDelete={() => remove(p.id, p.name)}
                      onClose={closeMenu}
                    />
                  )}
                </>
              )}
            </li>
          )
        })}
        {shown.length === 0 && <li className="hint">No project matches “{query}”.</li>}
      </ul>
    </Panel>
  )
}
