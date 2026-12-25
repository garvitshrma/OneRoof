import { Handle, Position, useReactFlow, type Node, type NodeProps } from '@xyflow/react'

type CodeNodeData = { folderPath?: string; projectName?: string; isGitRepo?: boolean }
type CodeNodeType = Node<CodeNodeData, 'code'>

export default function CodeNode({ id, data }: NodeProps<CodeNodeType>): React.JSX.Element {
  const { updateNodeData } = useReactFlow()

  async function chooseFolder(): Promise<void> {
    const result = await window.oneroof.pickFolder()
    if (result) updateNodeData(id, result)
  }

  return (
    <div className="node">
      <div className="node-title">📁 Code</div>
      {data.projectName ? (
        <>
          <div>
            <strong>{data.projectName}</strong>
          </div>
          <small style={{ opacity: 0.6 }}>{data.folderPath}</small>
          <div style={{ margin: '6px 0' }}>
            {data.isGitRepo ? '✓ Git repo' : 'Not on GitHub yet'}
          </div>
          <button className="nodrag" onClick={chooseFolder}>
            Change
          </button>
        </>
      ) : (
        <button className="nodrag" onClick={chooseFolder}>
          Choose folder
        </button>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  )
}
