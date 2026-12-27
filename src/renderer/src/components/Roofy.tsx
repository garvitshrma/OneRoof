// Roofy: oneroof's mascot, a little house with a face. Used as the logo and
// as the friendly guide in empty states.
const INK = '#3a2e28'
const ink = {
  fill: 'none',
  stroke: INK,
  strokeWidth: 2.6,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const
}

export default function Roofy({
  size = 40,
  mood = 'happy'
}: {
  size?: number
  mood?: 'happy' | 'wow'
}): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="roofy">
      <path {...ink} fill="#ff8a65" d="M5 31 32 8l27 23-4.5 4L32 15.5 9.5 35 5 31Z" />
      <path
        {...ink}
        fill="#fff4dc"
        d="M12 31.5 32 14l20 17.5V54c0 1.5-1 2.5-2.5 2.5h-35C13 56.5 12 55.5 12 54V31.5Z"
      />
      <path {...ink} fill="#c9b8ff" d="M43 12V6.5h5.5V17" />
      <circle cx="25" cy="37" r="2.8" fill={INK} />
      <circle cx="39" cy="37" r="2.8" fill={INK} />
      <circle cx="26" cy="36" r="0.9" fill="#fff" />
      <circle cx="40" cy="36" r="0.9" fill="#fff" />
      <ellipse cx="20.5" cy="43" rx="3" ry="2" fill="#ffb8cc" />
      <ellipse cx="43.5" cy="43" rx="3" ry="2" fill="#ffb8cc" />
      {mood === 'wow' ? (
        <ellipse {...ink} fill="#ff8a65" cx="32" cy="45" rx="3" ry="3.6" strokeWidth="2.2" />
      ) : (
        <path {...ink} d="M27 43.5c2.8 3.2 7.2 3.2 10 0" strokeWidth="2.4" />
      )}
    </svg>
  )
}
