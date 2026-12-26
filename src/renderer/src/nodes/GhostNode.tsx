import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import { BLOCK_LABEL, type BlockType } from '../commands'
import { BlockIcon } from './icons'

type GhostData = { blockType: BlockType; title?: string; order?: number }

// A block the AI plans to add. See-through until the plan runs.
export default function GhostNode({ data }: NodeProps<Node<GhostData>>): React.JSX.Element {
  return (
    <div
      className={`node node--${data.blockType} node--ghost`}
      style={{ animationDelay: `${(data.order ?? 0) * 120}ms` }}
    >
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="node-header">
        <BlockIcon type={data.blockType} />
        <span>{BLOCK_LABEL[data.blockType] ?? 'Block'}</span>
        <span className="ghost-tag">planned</span>
      </div>
      <div className="node-body">
        <p className="hint">{data.title ?? 'The AI will add this block'}</p>
      </div>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  )
}
