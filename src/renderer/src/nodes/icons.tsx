// Block icons: a clean line icon on a small pastel tile with a folded corner.
// Friendly, but grown-up.
type IconProps = { size?: number }

const line = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const
}

function Tile({
  kind,
  size,
  children
}: {
  kind: string
  size: number
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <span
      className={`block-tile block-tile--${kind}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg width={size * 0.56} height={size * 0.56} viewBox="0 0 20 20">
        {children}
      </svg>
    </span>
  )
}

export function FolderIcon({ size = 34 }: IconProps): React.JSX.Element {
  return (
    <Tile kind="code" size={size}>
      <path
        {...line}
        d="M2.5 5.5c0-.8.6-1.5 1.5-1.5h3.6l1.7 1.8H16c.8 0 1.5.7 1.5 1.5v7.7c0 .8-.7 1.5-1.5 1.5H4c-.9 0-1.5-.7-1.5-1.5V5.5Z"
      />
      <path {...line} d="m8 10-1.8 1.6L8 13.2M12 10l1.8 1.6-1.8 1.6" />
    </Tile>
  )
}

export function RepoIcon({ size = 34 }: IconProps): React.JSX.Element {
  return (
    <Tile kind="github" size={size}>
      <circle {...line} cx="6" cy="4.5" r="1.8" />
      <circle {...line} cx="6" cy="15.5" r="1.8" />
      <circle {...line} cx="14" cy="8" r="1.8" />
      <path {...line} d="M6 6.3v7.4M14 9.8c0 2.6-2.4 3.2-6.4 4.3" />
    </Tile>
  )
}

export function DeployIcon({ size = 34 }: IconProps): React.JSX.Element {
  return (
    <Tile kind="vercel" size={size}>
      <circle {...line} cx="10" cy="10" r="7" />
      <path
        {...line}
        d="M3 10h14M10 3c2 2 2.8 4.4 2.8 7S12 15 10 17c-2-2-2.8-4.4-2.8-7S8 5 10 3Z"
      />
    </Tile>
  )
}

export function ServerIcon({ size = 34 }: IconProps): React.JSX.Element {
  return (
    <Tile kind="render" size={size}>
      <rect {...line} x="3" y="3.5" width="14" height="5.5" rx="1.6" />
      <rect {...line} x="3" y="11" width="14" height="5.5" rx="1.6" />
      <path {...line} d="M6 6.25h.01M6 13.75h.01M10 6.25h4M10 13.75h4" strokeWidth="2" />
    </Tile>
  )
}

export function KeyIcon({ size = 34 }: IconProps): React.JSX.Element {
  return (
    <Tile kind="secrets" size={size}>
      <circle {...line} cx="7" cy="10" r="3.6" />
      <path {...line} d="M10.6 10H17.5M14.5 10v2.6M16.8 10v2" />
    </Tile>
  )
}

const BLOCK_ICONS = {
  code: FolderIcon,
  github: RepoIcon,
  vercel: DeployIcon,
  render: ServerIcon,
  secrets: KeyIcon
}

export function BlockIcon({ type, size = 34 }: { type: string; size?: number }): React.JSX.Element {
  const Icon = BLOCK_ICONS[type as keyof typeof BLOCK_ICONS] ?? FolderIcon
  return <Icon size={size} />
}
