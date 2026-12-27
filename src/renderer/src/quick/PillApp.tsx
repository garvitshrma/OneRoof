import { useEffect, useRef, useState } from 'react'
import { blub } from './sound'

// A thin pill at the top edge of the screen. Rest the mouse on it for a
// moment and the quick tab opens (a short wait, so passing by doesn't).
export default function PillApp(): React.JSX.Element {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [sound, setSound] = useState(true)

  useEffect(() => {
    window.oneroof.quick
      .getSettings()
      .then((s) => setSound(s.sound))
      .catch(() => {})
  }, [])

  const enter = (): void => {
    if (sound) blub()
    timer.current = setTimeout(() => window.oneroof.quick.open(), 220)
  }
  const leave = (): void => {
    if (timer.current) clearTimeout(timer.current)
  }
  return (
    <div
      className="pill-zone"
      onMouseEnter={enter}
      onMouseLeave={leave}
      onClick={() => window.oneroof.quick.open()}
      title="oneroof"
    >
      <div className="pill-bar" />
    </div>
  )
}
