import { useEffect } from 'react'
import { blub } from './sound'

// A thin pill at the top edge of the screen. oneroof itself watches the cursor
// (mouse events on see-through windows are unreliable on Windows): resting on
// the pill opens the quick tab, and oneroof says when to play the blub, once
// per visit. A click opens it straight away.
export default function PillApp(): React.JSX.Element {
  useEffect(() => window.oneroof.quick.onBlub(() => blub()), [])
  return (
    <div className="pill-zone" onClick={() => window.oneroof.quick.open()} title="oneroof">
      <div className="pill-bar" />
    </div>
  )
}
