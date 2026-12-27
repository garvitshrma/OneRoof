import { useEffect, useState } from 'react'

// The layer behind the quick tab: a dark fog across the top of the screen,
// and any click on it closes the tab.
export default function CatchApp(): React.JSX.Element {
  // Replay the fade-in each time the layer is shown again
  const [shown, setShown] = useState(0)
  useEffect(() => {
    const onVis = (): void => {
      if (document.visibilityState === 'visible') setShown((n) => n + 1)
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  const close = (): void => window.oneroof.quick.hide()
  return (
    <div
      className="catch-zone"
      onMouseDown={close}
      onContextMenu={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="catch-fog" key={shown} />
    </div>
  )
}
