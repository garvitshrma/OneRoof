import { Handle, Position, useReactFlow, type Node, type NodeProps } from '@xyflow/react'
import { FolderIcon } from './icons'

type CodeNodeData = { folderPath?: string; projectName?: string; isGitRepo?: boolean }
type CodeNodeType = Node<CodeNodeData, 'code'>

export default function CodeNode({ id, data }: NodeProps<CodeNodeType>): React.JSX.Element {
  const { updateNodeData } = useReactFlow()

  async function chooseFolder(): Promise<void> {
    const result = await window.oneroof.pickFolder()
    if (result) updateNodeData(id, result)
  }

  return (
    <div className="node node--code">
      <div className="node-header">
        <FolderIcon />
        <span>Code</span>
      </div>

      <div className="node-body">
        {data.projectName ? (
          <>
            <div className="project-name">{data.projectName}</div>
            <div className="project-path" title={data.folderPath}>
              {data.folderPath}
            </div>
            <div className={`status ${data.isGitRepo ? 'status--ok' : 'status--idle'}`}>
              {data.isGitRepo ? 'Tracked with git' : 'Not on GitHub yet'}
            </div>
            <button className="nodrag btn btn--ghost" onClick={chooseFolder}>
              Change folder
            </button>
          </>
        ) : (
          <>
            <p className="hint">Pick the folder that holds your project.</p>
            <button className="nodrag btn btn--secondary" onClick={chooseFolder}>
              Choose folder
            </button>
          </>
        )}
      </div>

      <Handle type="source" position={Position.Right} />
    </div>
  )
}
