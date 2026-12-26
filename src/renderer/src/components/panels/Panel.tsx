// The frame every side panel shares: title, close button, scrolling body
export default function Panel({
  title,
  onClose,
  children
}: {
  title: string
  onClose: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section className="side-panel" aria-label={title}>
      <header className="side-panel-head">
        <h2>{title}</h2>
        <button className="ai-icon-btn" onClick={onClose} aria-label={`Close ${title}`}>
          ×
        </button>
      </header>
      <div className="side-panel-body">{children}</div>
    </section>
  )
}

// A clearly marked slot for something we haven't built yet
export function Soon({
  title,
  children
}: {
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="soon-card">
      <div className="soon-title">
        {title} <span className="soon-tag">Soon</span>
      </div>
      <p>{children}</p>
    </div>
  )
}
