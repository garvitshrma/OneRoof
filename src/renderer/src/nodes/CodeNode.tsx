import { useEffect } from 'react'
import { Handle, Position, useReactFlow, type Node, type NodeProps } from '@xyflow/react'
import { FolderIcon } from './icons'

type CodeNodeData = {
  folderPath?: string
  projectName?: string
  // live status, re-checked on load (not saved)
  isGitRepo?: boolean
  folderMissing?: boolean
  needsRepick?: boolean
}
type CodeNodeType = Node<CodeNodeData, 'code'>

export default function CodeNode({ id, data }: NodeProps<CodeNodeType>): React.JSX.Element {
  const { updateNodeData } = useReactFlow()

  // When the app opens with a saved folder, re-check the real folder on disk
  useEffect(() => {
    if (!data.folderPath) return
    window.oneroof.folderInfo(data.folderPath).then((info) =>
      updateNodeData(id, {
        isGitRepo: info.isGitRepo,
        folderMissing: info.allowed && !info.exists,
        needsRepick: !info.allowed
      })
    )
  }, [data.folderPath, id, updateNodeData])

  async function chooseFolder(): Promise<void> {
    const result = await window.oneroof.pickFolder()
    if (result) updateNodeData(id, { ...result, folderMissing: false, needsRepick: false })
  }

  return (
    <div className="node node--code">
      <div className="node-header">
        <FolderIcon />
        <span className="node-title">
          Your code<small>the folder on your computer</small>
        </span>
      </div>

      <div className="node-body">
        {data.projectName ? (
          <>
            <div className="project-name">{data.projectName}</div>
            <div className="project-path" title={data.folderPath}>
              {data.folderPath}
            </div>
            {data.folderMissing ? (
              <div className="status status--error">Folder not found. It may have moved.</div>
            ) : data.needsRepick ? (
              <div className="status status--idle">Choose this folder again to use it</div>
            ) : (
              <div className={`status ${data.isGitRepo ? 'status--ok' : 'status--idle'}`}>
                {data.isGitRepo ? 'Tracked with git' : 'Not on GitHub yet'}
              </div>
            )}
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
