import Panel, { Soon } from './Panel'

export default function ProjectsPanel({
  onClose,
  blockCount
}: {
  onClose: () => void
  blockCount: number
}): React.JSX.Element {
  return (
    <Panel title="Projects" onClose={onClose}>
      <div className="project-card is-current">
        <strong>My canvas</strong>
        <span>
          {blockCount} block{blockCount === 1 ? '' : 's'}, open now
        </span>
      </div>
      <button className="btn btn--secondary" disabled>
        New canvas
      </button>
      <Soon title="One canvas per project">
        Keep each app on its own canvas and switch between them here, with a search when the list
        grows.
      </Soon>
    </Panel>
  )
}
