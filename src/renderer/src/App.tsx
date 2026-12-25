import { useCallback } from 'react'
import {
  ReactFlow,
  Background,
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
  { id: 'code-1', type: 'code', position: { x: 100, y: 200 }, data: {} },
  { id: 'github-1', type: 'github', position: { x: 500, y: 200 }, data: {} }
]
const initialEdges: Edge[] = []

export default function App(): React.JSX.Element {
  const [nodes, , onNodesChange] = useNodesState(initialNodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges)

  const onConnect = useCallback((conn: Connection) => setEdges((e) => addEdge(conn, e)), [setEdges])

  return (
    <div style={{ width: '100vw', height: '100vh' }}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        forceColorMode="dark"
        fitView
      >
        <Background />
        <Controls />
        <MiniMap />
      </ReactFlow>
    </div>
  )
}
