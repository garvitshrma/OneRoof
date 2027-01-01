import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  useNodesState,
  useEdgesState,
  type Node,
  type Edge,
  type Connection,
  type Viewport,
  type XYPosition
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import CodeNode from './nodes/CodeNode'
import GithubNode from './nodes/GithubNode'
import VercelNode from './nodes/VercelNode'
import SecretsNode from './nodes/SecretsNode'
import RenderNode from './nodes/RenderNode'
import * as cmd from './commands'
import AddBlockMenu from './components/AddBlockMenu'
import { BlockBoundary } from './components/BlockBoundary'
import { withBoundary } from './components/withBoundary'
import AiDock from './components/AiDock'
import ClaudePanel from './components/ClaudePanel'
import TerminalDrawer from './components/TerminalDrawer'
import SiteView from './components/SiteView'
import { setMainView, useView } from './stores/view'
import { toggleTerminal, useTerminal } from './stores/terminal'
import ChangesPanel from './components/ChangesPanel'
import { setChangesOpen, useChanges } from './stores/changes'
import { setClaudeOpen, useClaude } from './stores/claude'
import Logo from './components/Logo'
import SetupWizard, { type SetupStart } from './components/SetupWizard'
import PutOnline, { type PutProgress, type PutSignal } from './components/PutOnline'
import { useRuns } from './stores/runs'
import { recall, remember } from './stores/remember'
import AreaNode, { type AreaData } from './nodes/AreaNode'
import { projectAreas } from './setup/areas'
import { findChain, isOnline, liveLinks } from './setup/putOnline'
import { bindCamera } from './setup/camera'
import { buildProjectCanvas, type ProjectScan } from './setup/smartCanvas'
import { Rail, StatusBar, TopBar, type PanelId, type SaveState } from './components/Frame'
import ActivityPanel from './components/panels/ActivityPanel'
import ProjectsPanel from './components/panels/ProjectsPanel'
import TemplatesPanel from './components/panels/TemplatesPanel'
import SettingsDialog from './components/settings/SettingsDialog'
import FeedbackDialog from './components/FeedbackDialog'
import { openFeedback } from './stores/feedback'
import GhostNode from './nodes/GhostNode'
import { setOpen, useAi } from './stores/ai'
import { approve, ghostsFor, reject, send } from './ai/agent'
import { focusBlock } from './setup/camera'
import { ConfirmHost } from './components/ConfirmDialog'
import { useTheme } from './theme'

// Each block is wrapped so a crash in one can't blank the whole canvas
const nodeTypes = {
  code: withBoundary('Code', CodeNode),
  github: withBoundary('GitHub', GithubNode),
  vercel: withBoundary('Vercel', VercelNode),
  secrets: withBoundary('Secrets', SecretsNode),
  render: withBoundary('Render', RenderNode),
  ghost: GhostNode,
  area: AreaNode
}

type SavedCanvas = NonNullable<Awaited<ReturnType<typeof window.oneroof.canvas.load>>>

// Live status is worked out fresh each time the app opens, so it's never saved
const LIVE_FIELDS = ['isGitRepo', 'folderMissing', 'needsRepick']

function serialize(nodes: Node[], edges: Edge[], viewport?: Viewport): SavedCanvas {
  return {
    version: 1,
    nodes: nodes.map(({ id, type, position, data }) => ({
      id,
      type,
      position,
      data: Object.fromEntries(Object.entries(data).filter(([key]) => !LIVE_FIELDS.includes(key)))
    })),
    edges: edges.map(({ id, source, target, sourceHandle, targetHandle, className }) => ({
      id,
      source,
      target,
      sourceHandle,
      targetHandle,
      className
    })),
    viewport
  }
}

// Something a canvas should do as soon as it opens (after a switch)
export type Pending =
  | { kind: 'put'; codeId: string; message?: string }
  | { kind: 'build'; folderPath: string; scan: ProjectScan; goOnline: boolean }
  | { kind: 'setup' }
  | { kind: 'ask'; text: string }
  | { kind: 'focus'; blockId?: string }
  | { kind: 'adopt'; folderPath: string; scan: ProjectScan; goOnline: boolean }

type CanvasList = Awaited<ReturnType<typeof window.oneroof.canvas.list>>
type QuickProject = NonNullable<
  Awaited<ReturnType<typeof window.oneroof.quick.getState>>
>['projects'][number]

export type ProjectsApi = {
  items: CanvasList['items']
  open: string[]
  active: string
  switchTo: (id: string) => void
  close: (id: string) => void
  newProject: () => void
  remove: (id: string) => void
  rename: (id: string, name: string) => void
}

const anyRunning = (): boolean =>
  Object.values(useRuns.getState().runs).some((r) => r?.status === 'running')

// The shell: one canvas per project, opened as tabs. Only the canvas in front
// is loaded; the others wait on disk (with a small summary for the quick tab).
export default function App(): React.JSX.Element {
  const [list, setList] = useState<CanvasList | null>(null)
  const [active, setActive] = useState<{ id: string; saved: SavedCanvas | null } | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  // Work for the canvas that's already open (from the quick tab)
  const [request, setRequest] = useState<{ n: number; job: Pending | null }>({ n: 0, job: null })
  const runHere = useCallback((job: Pending) => setRequest((r) => ({ n: r.n + 1, job })), [])
  // A request is for the canvas that's open when it arrives, and runs once.
  // Without clearing it, the next canvas to open would run it again (that
  // once pushed the website with another project's commit message).
  const onRequestDone = useCallback(() => setRequest((r) => ({ n: r.n, job: null })), [])
  const [notice, setNotice] = useState<string | null>(null)
  const live = useRef<QuickProject[]>([])

  const refresh = useCallback(async (): Promise<CanvasList> => {
    const l = await window.oneroof.canvas.list()
    setList(l)
    return l
  }, [])

  const open = useCallback(async (id: string, then?: Pending) => {
    // Opened before in this session? It's already here (this window is the one
    // that saves canvases, so the kept copy is always the latest)
    const saved =
      recall<SavedCanvas>(`canvas:${id}`) ??
      (await window.oneroof.canvas.load(id).catch(() => null))
    // A fresh start for the new canvas: its own undo history and progress
    cmd.clearHistory()
    setRequest((r) => ({ n: r.n, job: null })) // old requests stay with the old canvas
    useRuns.setState({ runs: {}, notes: {}, fastUntil: {} })
    useAi.setState({ items: [] })
    setPending(then ?? null)
    setActive({ id, saved })
  }, [])

  // First load: list the canvases (making the first one if there are none)
  useEffect(() => {
    void (async () => {
      let l = await window.oneroof.canvas.list()
      if (l.items.length === 0) {
        await window.oneroof.canvas.create('New project')
        l = await window.oneroof.canvas.list()
      }
      setList(l)
      await open(l.active ?? l.open[0] ?? l.items[0].id)
    })()
  }, [open])

  const say = useCallback((text: string) => {
    setNotice(text)
    setTimeout(() => setNotice((n) => (n === text ? null : n)), 3500)
  }, [])

  const switchTo = useCallback(
    async (id: string, then?: Pending) => {
      if (!list || active?.id === id) {
        if (then) setPending(then)
        return
      }
      if (anyRunning()) {
        say('Wait for the current step to finish before switching projects.')
        return
      }
      const openTabs = list.open.includes(id) ? list.open : [...list.open, id]
      await window.oneroof.canvas.setTabs({ open: openTabs, active: id })
      await refresh()
      await open(id, then)
    },
    [list, active, open, refresh, say]
  )

  const newProject = useCallback(
    async (then?: Pending) => {
      if (anyRunning()) {
        say('Wait for the current step to finish before starting a new project.')
        return
      }
      const made = await window.oneroof.canvas.create('New project')
      await refresh()
      await open(made.id, then ?? { kind: 'setup' })
    },
    [open, refresh, say]
  )

  const close = useCallback(
    async (id: string) => {
      if (!list || list.open.length <= 1) return
      const openTabs = list.open.filter((x) => x !== id)
      if (active?.id === id) {
        if (anyRunning()) {
          say('Wait for the current step to finish before closing this project.')
          return
        }
        const next = openTabs[Math.max(0, list.open.indexOf(id) - 1)] ?? openTabs[0]
        await window.oneroof.canvas.setTabs({ open: openTabs, active: next })
        await refresh()
        await open(next)
      } else {
        await window.oneroof.canvas.setTabs({ open: openTabs, active: active?.id ?? null })
        await refresh()
      }
    },
    [list, active, open, refresh, say]
  )

  const remove = useCallback(
    async (id: string) => {
      if (!list) return
      if (active?.id === id && anyRunning()) {
        say('Wait for the current step to finish first.')
        return
      }
      await window.oneroof.canvas.remove(id)
      const l = await refresh()
      if (l.items.length === 0) {
        await newProject()
      } else if (active?.id === id) {
        const next = l.active ?? l.items[0].id
        if (!l.open.includes(next))
          await window.oneroof.canvas.setTabs({ open: [next], active: next })
        await refresh()
        await open(next)
      }
    },
    [list, active, open, refresh, newProject, say]
  )

  const rename = useCallback(
    async (id: string, name: string) => {
      await window.oneroof.canvas.rename(id, name)
      await refresh()
    },
    [refresh]
  )

  // The quick tab lists every project: the open canvas live, the rest from
  // the summary saved with each canvas
  const publish = useCallback(() => {
    if (!list || !active) return
    const others = list.items
      .filter((i) => i.id !== active.id)
      .flatMap((i) => (i.summary ?? []).map((p) => ({ ...p, canvasId: i.id, progress: undefined })))
    const mine = live.current.map((p) => ({ ...p, canvasId: active.id }))
    // The AI chat of the open canvas, for the quick tab's Ask box
    const ai = useAi.getState()
    const lastUser = ai.items.map((i) => i.role).lastIndexOf('user')
    const reply = [...ai.items].reverse().find((i) => i.role === 'assistant')
    const replyAt = reply ? ai.items.indexOf(reply) : -1
    window.oneroof.quick.publish({
      projects: [...mine, ...others],
      ai: {
        canvasId: active.id,
        project: list.items.find((i) => i.id === active.id)?.name ?? 'this project',
        thinking: ai.thinking,
        question: lastUser >= 0 ? ai.items[lastUser].text : undefined,
        reply:
          reply && replyAt > lastUser
            ? {
                itemId: reply.id,
                text: reply.text,
                error: reply.error,
                plan: reply.plan && {
                  state: reply.plan.state,
                  approved: reply.plan.approved,
                  steps: reply.plan.steps.map((s) => ({
                    label: s.label,
                    status: s.status,
                    error: s.error
                  }))
                }
              }
            : undefined
      }
    })
  }, [list, active])
  useEffect(() => publish(), [publish])
  useEffect(() => useAi.subscribe(publish), [publish])
  const onLive = useCallback(
    (projects: QuickProject[]) => {
      live.current = projects
      publish()
    },
    [publish]
  )

  // A request from the quick tab: run it here, or open that project first
  useEffect(
    () =>
      window.oneroof.quick.onPut(({ codeId, message, canvasId }) => {
        if (!active) return
        const job: Pending = { kind: 'put', codeId, message }
        if (!canvasId || canvasId === active.id) runHere(job)
        else void switchTo(canvasId, job)
      }),
    [active, switchTo, runHere]
  )
  // Ask the AI, decide on its plan, or open a block, from the quick tab
  useEffect(
    () =>
      window.oneroof.quick.onCommand((c) => {
        if (!active) return
        if (c.type === 'add-folder') {
          // An AI editor asked (and you allowed) to put a folder online: look
          // inside it like setup does, then lay it out on a canvas of its own
          void (async () => {
            const scan: ProjectScan = await window.oneroof.project.scan(c.folderPath)
            if (scan.remote) {
              scan.existing = await window.oneroof.project
                .findExisting(`${scan.remote.owner}/${scan.remote.repo}`)
                .catch(() => undefined)
            }
            runHere({ kind: 'adopt', folderPath: c.folderPath, scan, goOnline: c.goOnline })
          })().catch(() => {})
          return
        }
        if (c.type === 'feedback') {
          openFeedback()
          return
        }
        if (c.type === 'open-ai') {
          setOpen(true) // the AI chat, where its key and model are set
          return
        }
        if (c.type === 'ai-decide') {
          if (c.approve) approve(c.itemId)
          else reject(c.itemId)
          return
        }
        const job: Pending =
          c.type === 'ask' ? { kind: 'ask', text: c.text } : { kind: 'focus', blockId: c.blockId }
        if (!c.canvasId || c.canvasId === active.id) runHere(job)
        else void switchTo(c.canvasId, job)
      }),
    [active, switchTo, runHere]
  )

  // Stable callbacks: the canvas saves when these change, so they mustn't
  // change on every render
  const onSaved = useCallback(() => void refresh(), [refresh])
  const startElsewhere = useCallback((then: Pending) => void newProject(then), [newProject])
  const onPendingDone = useCallback(() => setPending(null), [])

  if (!list || !active) return <div className="app" />
  const projects: ProjectsApi = {
    items: list.items,
    open: list.open,
    active: active.id,
    switchTo: (id) => void switchTo(id),
    close: (id) => void close(id),
    newProject: () => void newProject(),
    remove: (id) => void remove(id),
    rename: (id, name) => void rename(id, name)
  }
  // Keyed by canvas: switching projects gives a clean canvas, its own view
  return (
    <ReactFlowProvider key={active.id}>
      <Canvas
        canvasId={active.id}
        saved={active.saved}
        projects={projects}
        pending={pending}
        onPendingDone={onPendingDone}
        request={request}
        onRequestDone={onRequestDone}
        onLive={onLive}
        onSaved={onSaved}
        startElsewhere={startElsewhere}
        notice={notice}
      />
    </ReactFlowProvider>
  )
}

const SETUP_DONE = 'oneroof.setupDone'
const setupDone = (): boolean => {
  try {
    return localStorage.getItem(SETUP_DONE) === '1'
  } catch {
    return true
  }
}

function Canvas({
  canvasId,
  saved,
  projects,
  pending,
  onPendingDone,
  request,
  onRequestDone,
  onLive,
  onSaved,
  startElsewhere,
  notice
}: {
  canvasId: string
  saved: SavedCanvas | null
  projects: ProjectsApi
  pending: Pending | null
  onPendingDone: () => void
  request: { n: number; job: Pending | null }
  onRequestDone: () => void
  onLive: (projects: QuickProject[]) => void
  onSaved: () => void
  startElsewhere: (then: Pending) => void
  notice: string | null
}): React.JSX.Element {
  const hasSaved = !!saved && saved.nodes.length > 0
  // First run (nobody has picked a folder yet): open the setup
  const [setup, setSetup] = useState<SetupStart | null>(() =>
    !setupDone() &&
    !((saved?.nodes ?? []) as Node[]).some(
      (n) => n.type === 'code' && (n.data as { folderPath?: string }).folderPath
    )
      ? 'welcome'
      : null
  )
  const [putSignal, setPutSignal] = useState<PutSignal>({ n: 0, codeId: null, auto: false })
  const [busyProject, setBusyProject] = useState<string | null>(null)
  const putProject = useCallback(
    (codeId: string, auto = false, message?: string) =>
      setPutSignal((s) => ({ n: s.n + 1, codeId, auto, message })),
    []
  )
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(
    hasSaved ? (saved.nodes as Node[]) : []
  )
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(
    hasSaved ? (saved.edges as Edge[]) : []
  )
  const initialViewport = hasSaved ? saved.viewport : undefined
  const viewport = useRef<Viewport | undefined>(initialViewport)
  const latest = useRef<SavedCanvas | null>(null)

  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null)
  const say = useCallback((text: string, error = false) => setToast({ text, error }), [])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), toast.error ? 4000 : 1800)
    return () => clearTimeout(t)
  }, [toast])

  // Give the command layer a way to read and change the canvas.
  // The refs update immediately, so a command that adds a block and then
  // connects it (before React re-renders) still sees the new block.
  const nodesRef = useRef(nodes)
  const edgesRef = useRef(edges)
  useLayoutEffect(() => {
    nodesRef.current = nodes
    edgesRef.current = edges
  }, [nodes, edges])
  useEffect(
    () =>
      cmd.bindCanvas({
        getNodes: () => nodesRef.current,
        getEdges: () => edgesRef.current,
        setNodes: (update) => {
          nodesRef.current = update(nodesRef.current)
          setNodes(update)
        },
        setEdges: (update) => {
          edgesRef.current = update(edgesRef.current)
          setEdges(update)
        }
      }),
    [setNodes, setEdges]
  )

  // Route live progress from the main process into the runs store
  useEffect(() => cmd.listenForProgress(), [])

  // Try one of these in DevTools (Ctrl+Shift+I) while running npm run dev
  useEffect(() => {
    if (import.meta.env.DEV) {
      ;(window as unknown as Record<string, unknown>).oneroofCommands = cmd
      void import('./ai/evals').then((evals) => {
        ;(window as unknown as Record<string, unknown>).oneroofEvals = evals
      })
    }
  }, [])

  // Add-block menu: from the toolbar button (block goes in the middle of the
  // view) or from a right-click (block goes where you clicked)
  const { screenToFlowPosition, fitView, setCenter } = useReactFlow()

  // Setup and the checklist move the view to the block being worked on
  useEffect(
    () =>
      bindCamera({
        focus: (blockId, opts) => {
          const n = nodesRef.current.find((x) => x.id === blockId)
          if (!n) return
          const w = n.measured?.width ?? 270
          const h = n.measured?.height ?? 220
          void setCenter(n.position.x + w / 2, n.position.y + h / 2, {
            zoom: opts?.zoom ?? 0.95,
            duration: opts?.duration ?? 420
          })
        },
        fitAll: () => void fitView({ padding: 0.22, maxZoom: 1, duration: 550 })
      }),
    [setCenter, fitView]
  )
  const [menu, setMenu] = useState<{ x: number; y: number; at?: XYPosition } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const onPaneContextMenu = useCallback(
    (e: MouseEvent | React.MouseEvent) => {
      e.preventDefault()
      setMenu({
        x: e.clientX,
        y: e.clientY,
        at: screenToFlowPosition({ x: e.clientX, y: e.clientY })
      })
    },
    [screenToFlowPosition]
  )
  const addBlock = useCallback(
    (type: cmd.BlockType) => {
      const middle = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
      const position = menu?.at ?? { x: middle.x - 140, y: middle.y - 100 }
      setMenu(null)
      cmd
        .run('canvas.addBlock', { type, position })
        .then(() => say(`Added a ${cmd.BLOCK_LABEL[type]} block · Ctrl+Z to undo`))
        .catch((err: Error) => say(err.message, true))
    },
    [menu, screenToFlowPosition, say]
  )

  // Drawing a line by hand goes through the same command the AI will use
  const onConnect = useCallback(
    (conn: Connection) => {
      cmd
        .run('canvas.connect', { from: conn.source, to: conn.target })
        .catch((err: Error) => say(err.message, true))
    },
    [say]
  )

  // Delete key: do it as commands (one undo step), not React Flow's own delete
  const onBeforeDelete = useCallback(
    async ({ nodes: gone, edges: lines }: { nodes: Node[]; edges: Edge[] }) => {
      const goneIds = new Set(gone.map((n) => n.id))
      try {
        await cmd.grouped('Delete', async () => {
          for (const line of lines) {
            if (goneIds.has(line.source) || goneIds.has(line.target)) continue
            await cmd.run('canvas.disconnect', { from: line.source, to: line.target })
          }
          for (const node of gone) await cmd.run('canvas.removeBlock', { blockId: node.id })
        })
      } catch (err) {
        say((err as Error).message, true)
      }
      return false
    },
    [say]
  )

  // Dragging is direct manipulation (60 updates a second), so it isn't a
  // command while it happens. When the drag ends we record ONE undo step.
  const dragStart = useRef(new Map<string, XYPosition>())
  // Dragging a project frame moves every block in it
  const frameDrag = useRef<{ from: XYPosition; members: Map<string, XYPosition> } | null>(null)
  const onNodeDragStart = useCallback((_e: unknown, node: Node, dragged: Node[]) => {
    if (node.type === 'area') {
      const ids = new Set((node.data as { members?: string[] }).members ?? [])
      const members = new Map(
        nodesRef.current.filter((n) => ids.has(n.id)).map((n) => [n.id, n.position])
      )
      frameDrag.current = { from: node.position, members }
      dragStart.current = members
      return
    }
    frameDrag.current = null
    dragStart.current = new Map(dragged.map((n) => [n.id, n.position]))
  }, [])
  const onNodeDrag = useCallback(
    (_e: unknown, node: Node) => {
      const f = frameDrag.current
      if (!f || node.type !== 'area') return
      const dx = node.position.x - f.from.x
      const dy = node.position.y - f.from.y
      setNodes((ns) =>
        ns.map((n) => {
          const p = f.members.get(n.id)
          return p ? { ...n, position: { x: p.x + dx, y: p.y + dy } } : n
        })
      )
    },
    [setNodes]
  )
  const onNodeDragStop = useCallback(
    (_e: unknown, _n: Node, dragged: Node[]) => {
      const before = dragStart.current
      const moving = frameDrag.current ? nodesRef.current.filter((n) => before.has(n.id)) : dragged
      frameDrag.current = null
      const after = new Map(moving.map((n) => [n.id, n.position]))
      const moved = [...after].some(([id, p]) => {
        const b = before.get(id)
        return !b || b.x !== p.x || b.y !== p.y
      })
      if (!moved) return
      const place = (positions: Map<string, XYPosition>) => (): void =>
        setNodes((ns) =>
          ns.map((n) => (positions.has(n.id) ? { ...n, position: positions.get(n.id)! } : n))
        )
      cmd.record({ label: 'Move', undo: place(before), redo: place(after) })
    },
    [setNodes]
  )

  // Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y. Inside a text box, let the box undo its own typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement
      if (el.closest('input, textarea, [contenteditable="true"]')) return
      if (!(e.ctrlKey || e.metaKey)) return
      const key = e.key.toLowerCase()
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault()
        const label = cmd.undo()
        say(label ? `Undid: ${label}` : 'Nothing to undo')
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault()
        cmd
          .redo()
          .then((label) => say(label ? `Redid: ${label}` : 'Nothing to redo'))
          .catch((err: Error) => say(err.message, true))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [say])

  // Saved with the canvas: its tab name (the project's folder name) and a
  // summary of its projects, so the quick tab can list it while it's closed
  const liveProjects = useRef<QuickProject[]>([])
  const meta = useCallback(() => {
    const code = nodesRef.current.find(
      (n) => n.type === 'code' && (n.data as { projectName?: string }).projectName
    )
    return {
      name: (code?.data as { projectName?: string } | undefined)?.projectName,
      summary: liveProjects.current.map((p) => ({ ...p, progress: undefined }))
    }
  }, [])

  // Autosave, debounced: wait until changes pause for 500ms, then save once
  const [saveState, setSaveState] = useState<SaveState>('saved')
  useEffect(() => {
    latest.current = serialize(nodes, edges, viewport.current)
    remember(`canvas:${canvasId}`, latest.current)
    const timer = setTimeout(() => {
      if (!latest.current) return
      setSaveState('saving')
      Promise.resolve(window.oneroof.canvas.save(canvasId, latest.current, meta()))
        .then(() => {
          setSaveState('saved')
          onSaved()
        })
        .catch(() => setSaveState('error'))
    }, 500)
    return () => clearTimeout(timer)
  }, [nodes, edges, canvasId, meta, onSaved])

  // Remember pan/zoom when the user stops moving the canvas
  const onMoveEnd = useCallback(
    (_event: unknown, vp: Viewport) => {
      viewport.current = vp
      if (latest.current) {
        latest.current = { ...latest.current, viewport: vp }
        remember(`canvas:${canvasId}`, latest.current)
        window.oneroof.canvas.save(canvasId, latest.current, meta())
      }
    },
    [canvasId, meta]
  )

  // Closing the window, or switching to another project, inside the 500ms
  // gap? Save immediately.
  useEffect(() => {
    const flush = (): void => {
      if (latest.current) window.oneroof.canvas.saveNow(canvasId, latest.current, meta())
    }
    window.addEventListener('beforeunload', flush)
    return () => {
      window.removeEventListener('beforeunload', flush)
      flush()
    }
  }, [canvasId, meta])

  // The AI's plan, drawn as see-through ghosts. Shown only, never saved.
  const aiItems = useAi((s) => s.items)
  const ghosts = useMemo(() => ghostsFor(aiItems, nodes), [aiItems, nodes])
  // Project frames sit behind their blocks. Worked out fresh, never saved.
  const areaNodes = useMemo((): Node[] => {
    const graph = { nodes, edges }
    return projectAreas(nodes, edges).map((a) => {
      const chain = findChain(a.codeId, graph)
      const hosts = !!(chain?.vercel || chain?.render)
      const online = isOnline(a.codeId, graph)
      const data: AreaData & { members: string[] } = {
        title: a.title,
        codeId: a.codeId,
        members: a.members,
        status:
          busyProject === a.codeId ? 'busy' : !hosts ? 'github' : online ? 'online' : 'offline',
        label: !chain
          ? 'Choose a folder first'
          : !hosts
            ? 'Save to GitHub'
            : online
              ? 'Save and update'
              : 'Put it online',
        onPut: (codeId) => (findChain(codeId) ? putProject(codeId) : undefined),
        onPreview: (() => {
          const folder = (nodes.find((n) => n.id === a.codeId)?.data as { folderPath?: string })
            ?.folderPath
          return folder
            ? () => {
                // The project's site shows in the Site view, right here
                setChangesOpen(false)
                setMainView('site')
              }
            : undefined
        })()
      }
      return {
        id: a.id,
        type: 'area',
        position: { x: a.x, y: a.y },
        width: a.width,
        height: a.height,
        data,
        zIndex: -1,
        dragHandle: '.area-head',
        selectable: false,
        deletable: false,
        connectable: false,
        focusable: false
      }
    })
  }, [nodes, edges, busyProject, putProject])
  // The quick tab shows the same projects. Publish them whenever they change,
  // and run its requests through the same checklist.
  const areasRef = useRef(areaNodes)
  const progress = useRef<Record<string, PutProgress>>({})
  const publishQuick = useCallback(() => {
    const runs = useRuns.getState().runs
    const projects = areasRef.current.map((a) => {
      const d = a.data as unknown as AreaData
      const p = progress.current[d.codeId]
      const run = p ? runs[p.blockId] : undefined
      let website: string | undefined
      try {
        website = liveLinks(d.codeId).website
      } catch {
        website = undefined
      }
      const chain = findChain(d.codeId, { nodes: nodesRef.current, edges: edgesRef.current })
      const vd = (chain?.vercel?.data ?? {}) as { projectId?: string }
      const rd = (chain?.render?.data ?? {}) as { serviceId?: string }
      return {
        codeId: d.codeId,
        title: d.title,
        status: d.status,
        label: d.label,
        folderPath: (chain?.code.data as { folderPath?: string } | undefined)?.folderPath,
        vercelProjectId: vd.projectId,
        renderServiceId: rd.serviceId,
        websiteBlockId: chain?.vercel?.id,
        backendBlockId: chain?.render?.id,
        hasSecrets: !!chain?.secrets,
        website,
        progress: p
          ? {
              index: p.index,
              total: p.total,
              step: p.step,
              live: p.state === 'running' && run?.status === 'running' ? run.message : undefined,
              state: p.state,
              error: p.error
            }
          : undefined
      }
    })
    liveProjects.current = projects
    onLive(projects)
  }, [onLive])
  useLayoutEffect(() => {
    areasRef.current = areaNodes
  }, [areaNodes])
  useEffect(() => {
    publishQuick()
  }, [areaNodes, publishQuick])
  useEffect(() => useRuns.subscribe(publishQuick), [publishQuick])
  const onProgress = useCallback(
    (p: PutProgress) => {
      progress.current = { ...progress.current, [p.codeId]: p }
      publishQuick()
      // A finished or failed run stays on the quick tab for a while, then clears
      if (p.state !== 'running') {
        setTimeout(() => {
          if (progress.current[p.codeId] === p) {
            const next = { ...progress.current }
            delete next[p.codeId]
            progress.current = next
            publishQuick()
          }
        }, 60_000)
      }
    },
    [publishQuick]
  )
  // Work from the shell or the quick tab, done the same way either way
  // onBuild is defined further down; jobs reach it through this ref
  const onBuildRef = useRef<(folderPath: string, scan: ProjectScan, goOnline: boolean) => void>(
    () => {}
  )
  const runJob = useCallback(
    (job: Pending) => {
      if (job.kind === 'setup') setSetup('folder')
      else if (job.kind === 'put') {
        if (findChain(job.codeId)) putProject(job.codeId, true, job.message)
      } else if (job.kind === 'ask') {
        void send(job.text, nodesRef.current, edgesRef.current)
      } else if (job.kind === 'adopt') {
        // same as finishing setup: a canvas of its own if this one is taken
        onBuildRef.current(job.folderPath, job.scan, job.goOnline)
      } else if (job.kind === 'focus') {
        if (job.blockId) focusBlock(job.blockId, { zoom: 1, duration: 450 })
      } else {
        buildProjectCanvas(job.folderPath, job.scan)
          .then((codeId) => setTimeout(() => putProject(codeId, job.goOnline), 600))
          .catch((err: Error) => say(err.message, true))
      }
    },
    [putProject, say]
  )
  const runJobRef = useRef(runJob)
  useEffect(() => {
    runJobRef.current = runJob
  })
  useEffect(() => {
    const job = request.job
    if (request.n === 0 || !job) return
    onRequestDone() // use it once
    setTimeout(() => runJobRef.current(job), 0)
  }, [request.n, request.job, onRequestDone])

  const shownNodes = useMemo(
    () => [...areaNodes, ...nodes, ...ghosts.nodes],
    [areaNodes, nodes, ghosts.nodes]
  )
  const shownEdges = useMemo(() => [...edges, ...ghosts.edges], [edges, ghosts.edges])

  // The Projects panel stays open across a switch (each project has its own
  // canvas, so this one starts again), until the person closes it
  const [panel, setPanel] = useState<PanelId | null>(() =>
    recall<boolean>('projects-panel') ? 'projects' : null
  )
  useEffect(() => {
    remember('projects-panel', panel === 'projects')
  }, [panel])
  // The Claude panel works in this project's folder
  const claudeOpen = useClaude((s) => s.open)
  const projectFolder =
    (
      nodes.find((n) => n.type === 'code' && (n.data as { folderPath?: string }).folderPath)
        ?.data as { folderPath?: string } | undefined
    )?.folderPath ?? null
  // The Changes panel compares this project's folder with its last save, and saves through its GitHub block
  const changesOpen = useChanges((s) => s.open)
  // The middle shows the live site by default; the canvas and Changes are a click away
  const mainView = useView((s) => s.view)
  const showing: 'site' | 'canvas' | 'changes' = changesOpen
    ? 'changes'
    : mainView === 'site' && projectFolder
      ? 'site'
      : 'canvas'
  // The terminal drawer sits under the canvas, in this project's folder: hidden until opened
  const terminalOpen = useTerminal((s) => s.open)
  const terminalHeight = useTerminal((s) => s.height)
  const terminalBar = useTerminal((s) => s.bar)
  const githubId = nodes.find((n) => n.type === 'github')?.id ?? null
  // A preview asked for while oneroof is in use (by Claude, say) shows in the Site view
  useEffect(
    () =>
      window.oneroof.preview.onShowHere(() => {
        setChangesOpen(false)
        setMainView('site')
      }),
    []
  )
  // Point and change can hand a request to Claude: show the panel
  useEffect(
    () =>
      window.oneroof.claude.on('open', () => {
        setOpen(false)
        setClaudeOpen(true)
      }),
    []
  )
  const theme = useTheme()

  // Ctrl+, opens Settings, like most apps (it works even while typing)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault()
        setPanel((p) => (p === 'settings' ? null : 'settings'))
      }
      // Ctrl+Q quits oneroof (closing the window only hides it in the tray)
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'q') {
        e.preventDefault()
        window.oneroof.quick.quit()
      }
      // Ctrl+` shows and hides the terminal, like VS Code
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === 'Backquote') {
        e.preventDefault()
        toggleTerminal()
      }
      // Ctrl+Shift+G shows the changes, like VS Code's source control
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'g') {
        e.preventDefault()
        setChangesOpen(!useChanges.getState().open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const closeSetup = useCallback(() => {
    try {
      localStorage.setItem(SETUP_DONE, '1')
    } catch {
      // storage unavailable: the setup may show again next time, that's fine
    }
    setSetup(null)
  }, [])
  // Close the setup first, so people watch the blocks appear one by one
  const onBuild = useCallback(
    (folderPath: string, scan: ProjectScan, goOnline: boolean) => {
      closeSetup()
      setPanel(null)
      // One canvas per project: if this one is taken, the folder gets its own
      const taken = nodesRef.current.some(
        (n) => n.type === 'code' && (n.data as { folderPath?: string }).folderPath
      )
      if (taken) {
        startElsewhere({ kind: 'build', folderPath, scan, goOnline })
        return
      }
      setTimeout(() => {
        buildProjectCanvas(folderPath, scan)
          .then((codeId) => setTimeout(() => putProject(codeId, goOnline), 600))
          .catch((err: Error) => say(err.message, true))
      }, 200)
    },
    [closeSetup, say, putProject, startElsewhere]
  )
  useEffect(() => {
    onBuildRef.current = onBuild
  }, [onBuild])

  // Work handed over by the shell when this canvas opened
  useEffect(() => {
    if (!pending) return
    const job = pending
    onPendingDone()
    // A moment for the blocks to be measured and the camera to be ready
    setTimeout(() => runJobRef.current(job), 250)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending])

  // Messages from the shell (like "wait for the current step") show as toasts
  useEffect(() => {
    if (notice) setTimeout(() => say(notice, true), 0)
  }, [notice, say])
  const viewMiddle = useCallback(() => {
    const m = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
    return { x: m.x - 500, y: m.y - 200 }
  }, [screenToFlowPosition])

  return (
    <div className="app">
      {panel === 'settings' && <SettingsDialog onClose={() => setPanel(null)} />}
      <FeedbackDialog />
      <Rail active={panel} onPick={setPanel} />
      <TopBar
        saveState={saveState}
        menuOpen={!!menu}
        onAddClick={(r) => setMenu(menu ? null : { x: r.left, y: r.bottom + 8 })}
        onToast={say}
        projects={projects}
      />

      <main
        className="canvas-area has-terminal"
        style={
          {
            '--term-h': terminalOpen ? `${terminalHeight}px` : terminalBar ? '44px' : '0px'
          } as React.CSSProperties
        }
      >
        <ReactFlow
          nodes={shownNodes}
          edges={shownEdges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onPaneContextMenu={onPaneContextMenu}
          onBeforeDelete={onBeforeDelete}
          onNodeDragStart={onNodeDragStart}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onMoveEnd={onMoveEnd}
          forceColorMode={theme}
          deleteKeyCode={['Backspace', 'Delete']}
          defaultViewport={initialViewport}
          fitView={!initialViewport}
          fitViewOptions={{ padding: 0.4, maxZoom: 1 }}
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={22}
            size={1.3}
            color={theme === 'light' ? '#cfcfd6' : '#2c2c31'}
          />
          <Controls showInteractive={false} />
        </ReactFlow>

        {panel === 'projects' && (
          <ProjectsPanel onClose={() => setPanel(null)} projects={projects} onPick={() => {}} />
        )}
        {panel === 'activity' && <ActivityPanel onClose={() => setPanel(null)} />}
        {panel === 'templates' && (
          <TemplatesPanel
            onClose={() => setPanel(null)}
            origin={viewMiddle}
            onDone={(text) => say(text)}
          />
        )}

        {nodes.length === 0 && (
          <div className="empty-hint">
            <Logo size={52} />
            <h2>Nothing here yet</h2>
            <p>Pick a folder and oneroof lays out everything it needs to go online.</p>
            <button className="btn btn--primary" onClick={() => setSetup('folder')}>
              Put a folder online
            </button>
            <span className="empty-alt">or right-click anywhere to add blocks yourself</span>
          </div>
        )}
        <BlockBoundary name="Put it online">
          <PutOnline
            nodes={nodes}
            edges={edges}
            signal={putSignal}
            onBusy={setBusyProject}
            onProgress={onProgress}
          />
        </BlockBoundary>
        {/* The Changes view takes the canvas's place; the switch goes between them */}
        {changesOpen && (
          <BlockBoundary name="Changes">
            <ChangesPanel
              key={projectFolder ?? 'none'}
              folder={projectFolder}
              githubId={githubId}
            />
          </BlockBoundary>
        )}
        {showing === 'site' && (
          <BlockBoundary name="Site">
            <SiteView
              key={projectFolder ?? 'none'}
              folder={projectFolder}
              onCanvas={() => setMainView('canvas')}
            />
          </BlockBoundary>
        )}
        <div className="view-switch" role="tablist" aria-label="View">
          {(
            [
              ['site', 'Site', 'Your live site: change it by drawing on it'],
              ['canvas', 'Canvas', 'How your project is connected'],
              ['changes', 'Changes', 'Changes since your last save (Ctrl+Shift+G)']
            ] as const
          ).map(([id, label, tip]) => (
            <button
              key={id}
              role="tab"
              aria-selected={showing === id}
              className={showing === id ? 'is-on' : ''}
              title={tip}
              onClick={() => {
                if (id === 'changes') setChangesOpen(true)
                else {
                  setChangesOpen(false)
                  setMainView(id)
                }
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {/* Hidden until it's opened (Ctrl+`), unless Settings keeps its small bar showing */}
        {(terminalOpen || terminalBar) && (
          <BlockBoundary name="Terminal">
            <TerminalDrawer key={projectFolder ?? 'none'} folder={projectFolder} />
          </BlockBoundary>
        )}
        {toast && (
          <div className={`toast${toast.error ? ' toast--error' : ''}`} role="status">
            {toast.text}
          </div>
        )}
      </main>

      <StatusBar nodes={nodes} edges={edges} />
      <BlockBoundary name="AI">
        <AiDock nodes={nodes} edges={edges} />
      </BlockBoundary>
      {claudeOpen && (
        <BlockBoundary name="Claude">
          {/* One terminal per project: each project has its own Claude */}
          <ClaudePanel key={projectFolder ?? 'none'} folder={projectFolder} />
        </BlockBoundary>
      )}

      {setup && (
        <BlockBoundary name="Setup">
          <SetupWizard start={setup} onClose={closeSetup} onBuild={onBuild} />
        </BlockBoundary>
      )}
      <ConfirmHost />
      {menu && <AddBlockMenu x={menu.x} y={menu.y} onPick={addBlock} onClose={closeMenu} />}
    </div>
  )
}
