// oneroof's mark: one roof line over a soft blue tile
export default function Logo({ size = 34 }: { size?: number }): React.JSX.Element {
  return (
    <span className="logo-tile" style={{ width: size, height: size }} aria-hidden="true">
      <svg width={size * 0.6} height={size * 0.6} viewBox="0 0 20 20">
        <path
          d="M2.5 10.5 10 4l7.5 6.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M5.5 9.5v6h9v-6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.55"
        />
      </svg>
    </span>
  )
}
