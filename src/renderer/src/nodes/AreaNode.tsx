import type { Node, NodeProps } from '@xyflow/react'

// The frame drawn behind one project's blocks. Drag its top bar to move the
// whole project; the empty inside lets clicks through to the canvas.
export type AreaData = {
  title: string
  codeId: string
  status: 'online' | 'offline' | 'github' | 'busy'
  label: string
  onPut: (codeId: string) => void
}
type AreaNodeType = Node<AreaData, 'area'>

const STATUS: Record<AreaData['status'], string> = {
  online: 'Online',
  offline: 'Not online yet',
  github: 'On GitHub only',
  busy: 'Working…'
}

export default function AreaNode({ data }: NodeProps<AreaNodeType>): React.JSX.Element {
  return (
    <div className={`area area--${data.status}`}>
      <div className="area-head" title="Drag to move this project">
        <span className="area-grip" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="area-title">{data.title}</span>
        <span className="area-status">{STATUS[data.status]}</span>
        <button
          className="nodrag btn btn--primary area-btn"
          disabled={data.status === 'busy'}
          onClick={() => data.onPut(data.codeId)}
        >
          {data.label}
        </button>
      </div>
    </div>
  )
}
