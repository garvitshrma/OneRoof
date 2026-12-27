// Small line icons drawn for oneroof (inherit color from the parent via currentColor)

type IconProps = { size?: number }

export function FolderIcon({ size = 15 }: IconProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M1.75 4.25c0-.83.67-1.5 1.5-1.5h3.1l1.6 1.6h4.8c.83 0 1.5.67 1.5 1.5v6.4c0 .83-.67 1.5-1.5 1.5H3.25c-.83 0-1.5-.67-1.5-1.5v-8Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function RepoIcon({ size = 15 }: IconProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="4.5" cy="3.5" r="1.75" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="4.5" cy="12.5" r="1.75" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="11.5" cy="6" r="1.75" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M4.5 5.25v5.5M11.5 7.75c0 2-2 2.75-4.5 3.25"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function DeployIcon({ size = 15 }: IconProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M1.75 8h12.5M8 1.75c1.7 1.8 2.5 3.9 2.5 6.25S9.7 12.45 8 14.25M8 1.75C6.3 3.55 5.5 5.65 5.5 8s.8 4.45 2.5 6.25"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function KeyIcon({ size = 15 }: IconProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="5.5" cy="8" r="3.25" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M8.75 8h6M12.5 8v2.5M14.75 8v1.75"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function ServerIcon({ size = 15 }: IconProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="2.25"
        y="2.5"
        width="11.5"
        height="4.5"
        rx="1.2"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      <rect
        x="2.25"
        y="9"
        width="11.5"
        height="4.5"
        rx="1.2"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      <circle cx="5" cy="4.75" r="0.9" fill="currentColor" />
      <circle cx="5" cy="11.25" r="0.9" fill="currentColor" />
    </svg>
  )
}

const BLOCK_ICONS = {
  code: FolderIcon,
  github: RepoIcon,
  vercel: DeployIcon,
  render: ServerIcon,
  secrets: KeyIcon
}

export function BlockIcon({ type, size = 15 }: { type: string; size?: number }): React.JSX.Element {
  const Icon = BLOCK_ICONS[type as keyof typeof BLOCK_ICONS] ?? FolderIcon
  return <Icon size={size} />
}
