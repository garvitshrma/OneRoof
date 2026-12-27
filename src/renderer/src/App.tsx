import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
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
import Logo from './components/Logo'
import SetupWizard, { type SetupStart } from './components/SetupWizard'
import PutOnline, { type PutProgress, type PutSignal } from './components/PutOnline'
import { useRuns } from './stores/runs'
import AreaNode, { type AreaData } from './nodes/AreaNode'
import { projectAreas } from './setup/areas'
import { findChain, isOnline, liveLinks } from './setup/putOnline'
import { bindCamera } from './setup/camera'
import { buildProjectCanvas, type ProjectScan } from './setup/smartCanvas'
import { Rail, StatusBar, TopBar, type PanelId, type SaveState } from './components/Frame'
import ActivityPanel from './components/panels/ActivityPanel'
import ProjectsPanel from './components/panels/ProjectsPanel'
import TemplatesPanel from './components/panels/TemplatesPanel'
import ConnectionsPanel from './components/panels/ConnectionsPanel'
import SettingsPanel from './components/panels/SettingsPanel'
import GhostNode from './nodes/GhostNode'
import { useAi } from './stores/ai'
import { ghostsFor } from './ai/agent'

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

const initialNodes: Node[] = [
  { id: 'code-1', type: 'code', position: { x: 80, y: 200 }, data: {} },
  { id: 'github-1', type: 'github', position: { x: 460, y: 160 }, data: {} },
  { id: 'vercel-1', type: 'vercel', position: { x: 840, y: 180 }, data: {} },
  { id: 'secrets-1', type: 'secrets', position: { x: 460, y: 520 }, data: {} }
]
const initialEdges: Edge[] = []

// Mini-map dots use each block's type colour
const minimapColor = (node: Node): string =>
  node.type === 'code'
    ? '#E0A458'
    : node.type === 'github'
      ? '#A393EB'
      : node.type === 'vercel'
        ? '#5CC8D6'
        : node.type === 'secrets'
          ? '#E98AA8'
          : node.type === 'render'
            ? '#C9D46A'
            : node.type === 'area'
              ? 'rgba(255, 255, 255, 0.04)'
              : '#5B6B85'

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

export default function App(): React.JSX.Element {
  // undefined = still loading, null = nothing saved yet
  const [saved, setSaved] = useState<SavedCanvas | null | undefined>(undefined)

  useEffect(() => {
    window.oneroof.canvas
      .load()
      .then(setSaved)
      .catch(() => setSaved(null))
  }, [])

  if (saved === undefined) return <div className="app" />
  // The provider lets Canvas itself use React Flow hooks (screen → canvas positions)
  return (
    <ReactFlowProvider>
      <Canvas saved={saved} />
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

function Canvas({ saved }: { saved: SavedCanvas | null }): React.JSX.Element {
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
    hasSaved ? (saved.nodes as Node[]) : initialNodes
  )
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(
    hasSaved ? (saved.edges as Edge[]) : initialEdges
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

  // Autosave, debounced: wait until changes pause for 500ms, then save once
  const [saveState, setSaveState] = useState<SaveState>('saved')
  useEffect(() => {
    latest.current = serialize(nodes, edges, viewport.current)
    const timer = setTimeout(() => {
      if (!latest.current) return
      setSaveState('saving')
      Promise.resolve(window.oneroof.canvas.save(latest.current))
        .then(() => setSaveState('saved'))
        .catch(() => setSaveState('error'))
    }, 500)
    return () => clearTimeout(timer)
  }, [nodes, edges])

  // Remember pan/zoom when the user stops moving the canvas
  const onMoveEnd = useCallback((_event: unknown, vp: Viewport) => {
    viewport.current = vp
    if (latest.current) {
      latest.current = { ...latest.current, viewport: vp }
      window.oneroof.canvas.save(latest.current)
    }
  }, [])

  // Closing the window inside the 500ms gap? Save immediately.
  useEffect(() => {
    const flush = (): void => {
      if (latest.current) window.oneroof.canvas.saveNow(latest.current)
    }
    window.addEventListener('beforeunload', flush)
    return () => window.removeEventListener('beforeunload', flush)
  }, [])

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
        onPut: (codeId) => (findChain(codeId) ? putProject(codeId) : undefined)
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
      return {
        codeId: d.codeId,
        title: d.title,
        status: d.status,
        label: d.label,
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
    window.oneroof.quick.publish({ projects })
  }, [])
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
  useEffect(
    () =>
      window.oneroof.quick.onPut(({ codeId, message }) => {
        if (findChain(codeId)) putProject(codeId, true, message)
      }),
    [putProject]
  )

  const shownNodes = useMemo(
    () => [...areaNodes, ...nodes, ...ghosts.nodes],
    [areaNodes, nodes, ghosts.nodes]
  )
  const shownEdges = useMemo(() => [...edges, ...ghosts.edges], [edges, ghosts.edges])

  const [panel, setPanel] = useState<PanelId | null>(null)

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
      setTimeout(() => {
        buildProjectCanvas(folderPath, scan)
          .then((codeId) => setTimeout(() => putProject(codeId, goOnline), 600))
          .catch((err: Error) => say(err.message, true))
      }, 200)
    },
    [closeSetup, say, putProject]
  )
  const viewMiddle = useCallback(() => {
    const m = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
    return { x: m.x - 500, y: m.y - 200 }
  }, [screenToFlowPosition])

  return (
    <div className="app">
      <Rail active={panel} onPick={setPanel} />
      <TopBar
        saveState={saveState}
        menuOpen={!!menu}
        onAddClick={(r) => setMenu(menu ? null : { x: r.left, y: r.bottom + 8 })}
        onToast={say}
      />

      <main className="canvas-area">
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
          forceColorMode="dark"
          deleteKeyCode={['Backspace', 'Delete']}
          defaultViewport={initialViewport}
          fitView={!initialViewport}
          fitViewOptions={{ padding: 0.4, maxZoom: 1 }}
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.3} color="#2c2c31" />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable nodeColor={minimapColor} nodeStrokeWidth={0} />
        </ReactFlow>

        {panel === 'projects' && (
          <ProjectsPanel
            onClose={() => setPanel(null)}
            blockCount={nodes.length}
            onPutFolderOnline={() => setSetup('folder')}
          />
        )}
        {panel === 'activity' && <ActivityPanel onClose={() => setPanel(null)} />}
        {panel === 'templates' && (
          <TemplatesPanel
            onClose={() => setPanel(null)}
            origin={viewMiddle}
            onDone={(text) => say(text)}
          />
        )}
        {panel === 'connections' && <ConnectionsPanel onClose={() => setPanel(null)} />}
        {panel === 'settings' && <SettingsPanel onClose={() => setPanel(null)} />}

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

      {setup && (
        <BlockBoundary name="Setup">
          <SetupWizard start={setup} onClose={closeSetup} onBuild={onBuild} />
        </BlockBoundary>
      )}
      {menu && <AddBlockMenu x={menu.x} y={menu.y} onPick={addBlock} onClose={closeMenu} />}
    </div>
  )
}
