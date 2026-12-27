import Panel, { Soon } from './Panel'

export default function ProjectsPanel({
  onClose,
  blockCount,
  onPutFolderOnline
}: {
  onClose: () => void
  blockCount: number
  onPutFolderOnline: () => void
}): React.JSX.Element {
  return (
    <Panel title="Projects" onClose={onClose}>
      <div className="project-card is-current">
        <strong>My canvas</strong>
        <span>
          {blockCount} block{blockCount === 1 ? '' : 's'}, open now
        </span>
      </div>
      <button className="btn btn--primary" onClick={onPutFolderOnline}>
        Put a folder online
      </button>
      <p className="hint">
        oneroof looks inside the folder and adds the blocks it needs, next to what&apos;s already
        here.
      </p>
      <Soon title="One canvas per project">
        Keep each app on its own canvas and switch between them here, with a search when the list
        grows.
      </Soon>
    </Panel>
  )
}
