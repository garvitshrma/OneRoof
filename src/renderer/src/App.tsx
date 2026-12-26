import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ReactFlow,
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
import * as cmd from './commands'

const nodeTypes = { code: CodeNode, github: GithubNode, vercel: VercelNode, secrets: SecretsNode }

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

// Temporary until the add-block menu: add any starter block that's missing
function withStarterBlocks(nodes: Node[]): Node[] {
  const missing = initialNodes.filter((starter) => !nodes.some((n) => n.type === starter.type))
  return [...nodes, ...missing]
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
  return <Canvas saved={saved} />
}

function Canvas({ saved }: { saved: SavedCanvas | null }): React.JSX.Element {
  const hasSaved = !!saved && saved.nodes.length > 0
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(
    hasSaved ? withStarterBlocks(saved.nodes as Node[]) : initialNodes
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

  // Try one of these in DevTools (Ctrl+Shift+I) while running npm run dev
  useEffect(() => {
    if (import.meta.env.DEV) {
      ;(window as unknown as Record<string, unknown>).oneroofCommands = cmd
    }
  }, [])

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
  const onNodeDragStart = useCallback((_e: unknown, _n: Node, dragged: Node[]) => {
    dragStart.current = new Map(dragged.map((n) => [n.id, n.position]))
  }, [])
  const onNodeDragStop = useCallback(
    (_e: unknown, _n: Node, dragged: Node[]) => {
      const before = dragStart.current
      const after = new Map(dragged.map((n) => [n.id, n.position]))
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
  useEffect(() => {
    latest.current = serialize(nodes, edges, viewport.current)
    const timer = setTimeout(() => {
      if (latest.current) window.oneroof.canvas.save(latest.current)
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

  return (
    <div className="app">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onBeforeDelete={onBeforeDelete}
        onNodeDragStart={onNodeDragStart}
        onNodeDragStop={onNodeDragStop}
        onMoveEnd={onMoveEnd}
        forceColorMode="dark"
        deleteKeyCode={['Backspace', 'Delete']}
        defaultViewport={initialViewport}
        fitView={!initialViewport}
        fitViewOptions={{ padding: 0.4, maxZoom: 1 }}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.4} />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable nodeColor={minimapColor} nodeStrokeWidth={0} />
      </ReactFlow>
      {toast && (
        <div className={`toast${toast.error ? ' toast--error' : ''}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  )
}
