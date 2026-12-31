import { app, ipcMain } from 'electron'
import { existsSync, readFileSync, renameSync, unlinkSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { writeJsonAtomic } from './storage'

// One canvas per project. Each canvas is its own file in userData/canvases;
// index.json remembers their names, which ones are open as tabs, and a small
// summary of each (for the quick tab, which lists every project).

const CURRENT_VERSION = 1

export type SavedCanvas = {
  version: number
  nodes: unknown[]
  edges: unknown[]
  viewport?: { x: number; y: number; zoom: number }
}
type Summary = unknown[] // the quick tab's project rows; shape owned by the renderer
type Item = { id: string; name: string; createdAt: number; updatedAt: number; summary?: Summary }
type Index = { version: 1; items: Item[]; open: string[]; active: string | null }

const dir = (): string => join(app.getPath('userData'), 'canvases')
const indexFile = (): string => join(dir(), 'index.json')
const fileFor = (id: string): string => join(dir(), `${id}.json`)
const newId = (): string => `p-${Date.now().toString(36)}${randomBytes(3).toString('hex')}`
const safeId = (id: unknown): id is string => typeof id === 'string' && /^p-[a-z0-9]+$/.test(id)

function isValid(value: unknown): value is SavedCanvas {
  const c = value as SavedCanvas
  return !!c && typeof c.version === 'number' && Array.isArray(c.nodes) && Array.isArray(c.edges)
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

// ───── Splitting the old single canvas ─────
type RawNode = {
  id: string
  type?: string
  position: { x: number; y: number }
  data?: Record<string, unknown>
}
type RawEdge = { source: string; target: string }

// Every group of joined blocks that holds a Code block becomes one project
function split(old: SavedCanvas): Array<{ name: string; canvas: SavedCanvas }> {
  const nodes = old.nodes as RawNode[]
  const edges = old.edges as RawEdge[]
  const parent = new Map(nodes.map((n) => [n.id, n.id]))
  const root = (id: string): string => {
    let r = id
    while (parent.get(r) !== r) r = parent.get(r)!
    parent.set(id, r)
    return r
  }
  for (const e of edges) {
    if (parent.has(e.source) && parent.has(e.target)) parent.set(root(e.source), root(e.target))
  }
  const groups = new Map<string, RawNode[]>()
  for (const n of nodes) groups.set(root(n.id), [...(groups.get(root(n.id)) ?? []), n])

  const projects: Array<{ name: string; canvas: SavedCanvas }> = []
  const loose: RawNode[] = []
  for (const members of groups.values()) {
    const code = members.find((n) => n.type === 'code')
    if (!code) {
      loose.push(...members)
      continue
    }
    const ids = new Set(members.map((n) => n.id))
    projects.push({
      name: String(code.data?.projectName ?? 'New project'),
      canvas: {
        version: CURRENT_VERSION,
        nodes: members,
        edges: (old.edges as RawEdge[]).filter((e) => ids.has(e.source) && ids.has(e.target))
      }
    })
  }
  if (loose.length > 0) {
    const ids = new Set(loose.map((n) => n.id))
    projects.push({
      name: 'Loose blocks',
      canvas: {
        version: CURRENT_VERSION,
        nodes: loose,
        edges: (old.edges as RawEdge[]).filter((e) => ids.has(e.source) && ids.has(e.target))
      }
    })
  }
  return projects
}

let cached: Index | null = null

function writeIndex(index: Index): void {
  cached = index
  writeJsonAtomic(indexFile(), index)
}

function loadIndex(): Index {
  if (cached) return cached
  const found = readJson(indexFile()) as Index | null
  if (found && Array.isArray(found.items)) {
    // Drop entries whose file went missing
    found.items = found.items.filter((i) => safeId(i.id) && existsSync(fileFor(i.id)))
    found.open = found.open.filter((id) => found.items.some((i) => i.id === id))
    if (!found.active || !found.open.includes(found.active)) found.active = found.open[0] ?? null
    cached = found
    return found
  }

  // First run of this version: split the old shared canvas, if there is one
  const index: Index = { version: 1, items: [], open: [], active: null }
  const legacy = join(dir(), 'default.json')
  const old = readJson(legacy)
  if (isValid(old) && old.nodes.length > 0) {
    for (const p of split(old)) {
      const id = newId()
      writeJsonAtomic(fileFor(id), p.canvas)
      const now = Date.now()
      index.items.push({ id, name: p.name, createdAt: now, updatedAt: now })
      index.open.push(id)
    }
    // Keep the old file, renamed, in case anything needs recovering
    try {
      renameSync(legacy, join(dir(), 'default.before-split.json'))
    } catch {
      // fine: the split copies are what's used from now on
    }
  }
  index.active = index.open[0] ?? null
  writeIndex(index)
  return index
}

function create(name: string): Item {
  const index = loadIndex()
  const id = newId()
  writeJsonAtomic(fileFor(id), { version: CURRENT_VERSION, nodes: [], edges: [] })
  const now = Date.now()
  const item: Item = {
    id,
    name: name.slice(0, 80) || 'New project',
    createdAt: now,
    updatedAt: now
  }
  writeIndex({
    ...index,
    items: [...index.items, item],
    open: [...index.open, id],
    active: id
  })
  return item
}

function save(id: unknown, canvas: unknown, meta?: { name?: unknown; summary?: unknown }): void {
  if (!safeId(id) || !isValid(canvas)) return // never overwrite a good save with garbage
  const index = loadIndex()
  if (!index.items.some((i) => i.id === id)) return
  // Only blocks and lines count as a change; panning or just opening it doesn't
  const shape = (c: unknown): string => {
    const { nodes, edges } = (c ?? {}) as { nodes?: unknown; edges?: unknown }
    return JSON.stringify([nodes, edges])
  }
  const changed = shape(readJson(fileFor(id))) !== shape(canvas)
  writeJsonAtomic(fileFor(id), { ...canvas, version: CURRENT_VERSION })
  const name = typeof meta?.name === 'string' && meta.name.trim() ? meta.name.slice(0, 80) : null
  const summary = Array.isArray(meta?.summary) ? (meta.summary as Summary) : undefined
  writeIndex({
    ...index,
    items: index.items.map((i) =>
      i.id === id
        ? {
            ...i,
            ...(changed ? { updatedAt: Date.now() } : {}),
            ...(name ? { name } : {}),
            ...(summary ? { summary } : {})
          }
        : i
    )
  })
}

export function registerCanvasIpc(): void {
  ipcMain.handle('canvas:list', () => {
    const index = loadIndex()
    return {
      items: index.items.map(({ id, name, updatedAt, summary }) => ({
        id,
        name,
        updatedAt,
        summary
      })),
      open: index.open,
      active: index.active
    }
  })

  ipcMain.handle('canvas:load', (_e, id: unknown) => {
    if (!safeId(id) || !existsSync(fileFor(id))) return null
    const data = readJson(fileFor(id))
    if (!isValid(data) || data.version > CURRENT_VERSION) return null
    return data
  })

  ipcMain.handle('canvas:create', (_e, name: unknown) =>
    create(typeof name === 'string' ? name : 'New project')
  )

  // Which canvases are open as tabs, and which one is in front
  ipcMain.handle('canvas:set-tabs', (_e, tabs: { open?: unknown; active?: unknown }) => {
    const index = loadIndex()
    const known = new Set(index.items.map((i) => i.id))
    const open = Array.isArray(tabs.open)
      ? tabs.open.filter((id): id is string => known.has(id as string))
      : index.open
    const active =
      safeId(tabs.active) && open.includes(tabs.active) ? tabs.active : (open[0] ?? null)
    writeIndex({ ...index, open, active })
  })

  ipcMain.handle('canvas:rename', (_e, id: unknown, name: unknown) => {
    if (!safeId(id) || typeof name !== 'string' || !name.trim()) return
    const index = loadIndex()
    writeIndex({
      ...index,
      items: index.items.map((i) => (i.id === id ? { ...i, name: name.trim().slice(0, 80) } : i))
    })
  })

  // Deletes the canvas file only. Nothing on GitHub, Vercel or Render is touched.
  ipcMain.handle('canvas:delete', (_e, id: unknown) => {
    if (!safeId(id)) return
    const index = loadIndex()
    try {
      unlinkSync(fileFor(id))
    } catch {
      // already gone
    }
    const open = index.open.filter((x) => x !== id)
    writeIndex({
      ...index,
      items: index.items.filter((i) => i.id !== id),
      open,
      active: index.active === id ? (open[0] ?? null) : index.active
    })
  })

  ipcMain.handle(
    'canvas:save',
    (_e, id: unknown, canvas: unknown, meta?: { name?: unknown; summary?: unknown }) =>
      save(id, canvas, meta)
  )
  // Fire-and-forget version used while the window is closing or switching
  ipcMain.on(
    'canvas:save-now',
    (_e, id: unknown, canvas: unknown, meta?: { name?: unknown; summary?: unknown }) =>
      save(id, canvas, meta)
  )
}

// Has oneroof been set up yet (any canvas with a project on it)? A first run
// opens the main window for setup; after that oneroof starts in the quick tab.
export function hasProjects(): boolean {
  try {
    const index = JSON.parse(readFileSync(indexFile(), 'utf8')) as { items?: Item[] }
    return (index.items ?? []).some((i) => (i.summary?.length ?? 0) > 0)
  } catch {
    return false
  }
}
