import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  addEdge,
  useNodesState,
  useEdgesState,
  type Node,
  type Edge,
  type Connection,
  type Viewport
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import CodeNode from './nodes/CodeNode'
import GithubNode from './nodes/GithubNode'
import VercelNode from './nodes/VercelNode'

const nodeTypes = { code: CodeNode, github: GithubNode, vercel: VercelNode }

const initialNodes: Node[] = [
  { id: 'code-1', type: 'code', position: { x: 80, y: 200 }, data: {} },
  { id: 'github-1', type: 'github', position: { x: 460, y: 160 }, data: {} },
  { id: 'vercel-1', type: 'vercel', position: { x: 840, y: 180 }, data: {} }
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
  const [nodes, , onNodesChange] = useNodesState<Node>(
    hasSaved ? withStarterBlocks(saved.nodes as Node[]) : initialNodes
  )
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(
    hasSaved ? (saved.edges as Edge[]) : initialEdges
  )
  const initialViewport = hasSaved ? saved.viewport : undefined
  const viewport = useRef<Viewport | undefined>(initialViewport)
  const latest = useRef<SavedCanvas | null>(null)

  const onConnect = useCallback((conn: Connection) => setEdges((e) => addEdge(conn, e)), [setEdges])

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
    </div>
  )
}
