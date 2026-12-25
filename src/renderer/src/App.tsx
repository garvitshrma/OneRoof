import { useCallback } from 'react'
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
  type Connection
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import CodeNode from './nodes/CodeNode'
import GithubNode from './nodes/GithubNode'

const nodeTypes = { code: CodeNode, github: GithubNode }

const initialNodes: Node[] = [
  { id: 'code-1', type: 'code', position: { x: 80, y: 200 }, data: {} },
  { id: 'github-1', type: 'github', position: { x: 460, y: 160 }, data: {} }
]
const initialEdges: Edge[] = []

// Mini-map dots use each block's type colour
const minimapColor = (node: Node): string =>
  node.type === 'code' ? '#E0A458' : node.type === 'github' ? '#A393EB' : '#5B6B85'

export default function App(): React.JSX.Element {
  const [nodes, , onNodesChange] = useNodesState(initialNodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges)

  const onConnect = useCallback((conn: Connection) => setEdges((e) => addEdge(conn, e)), [setEdges])

  return (
    <div className="app">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        forceColorMode="dark"
        deleteKeyCode={['Backspace', 'Delete']}
        fitView
        fitViewOptions={{ padding: 0.4, maxZoom: 1 }}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.4} />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable nodeColor={minimapColor} nodeStrokeWidth={0} />
      </ReactFlow>
    </div>
  )
}
