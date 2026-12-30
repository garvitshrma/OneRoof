// Small line icons for the app frame. 16px, 1.5 stroke, currentColor.
type P = { size?: number }
const svg = (size: number, children: React.ReactNode): React.JSX.Element => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
)

// The oneroof mark: one roof over everything
export const RoofMark = ({ size = 22 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <path d="M1.5 8.5 8 2.5l6.5 6" strokeWidth="1.8" />
      <path d="M4 7v6.5h8V7" strokeWidth="1.3" opacity="0.55" />
    </>
  )
export const CanvasIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <rect x="2" y="2.5" width="5" height="4" rx="1" />
      <rect x="9" y="9.5" width="5" height="4" rx="1" />
      <path d="M7 4.5h2.5a1.5 1.5 0 0 1 1.5 1.5v3.5" />
    </>
  )
export const ProjectsIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <path d="M2.5 5h11v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" />
      <path d="M4.5 5V3.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1V5" />
    </>
  )
export const ActivityIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M8 5v3.25l2 1.25" />
    </>
  )
export const TemplatesIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
      <path d="M2.5 6.5h11M6.5 6.5v7" />
    </>
  )
export const PlugIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <path d="M6 2v3M10 2v3M4.5 5h7v2.5a3.5 3.5 0 0 1-7 0z" />
      <path d="M8 11v3" />
    </>
  )
// A cog with teeth (the old one was a circle with rays, and read as a sun).
// Drawn on a 24px grid for smoother teeth; shape after Lucide's "settings" (ISC licence).
export const GearIcon = ({ size = 16 }: P): React.JSX.Element => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
)
export const UndoIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <path d="M5.5 4 2.5 7l3 3" />
      <path d="M2.5 7h7a4 4 0 0 1 0 8H7" />
    </>
  )
export const RedoIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <path d="M10.5 4l3 3-3 3" />
      <path d="M13.5 7h-7a4 4 0 0 0 0 8H9" />
    </>
  )
export const PlusIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(size, <path d="M8 3v10M3 8h10" />)
export const SparkIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <path d="M8 1.5c.6 3.4 1.9 4.9 5.5 5.5-3.6.6-4.9 2.1-5.5 5.5-.6-3.4-1.9-4.9-5.5-5.5 3.6-.6 4.9-2.1 5.5-5.5z" />
  )

// An eye: Claude, with eyes on the preview
export const EyeIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="2" />
    </>
  )

// ─── Settings sections ───
export const SlidersIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" />
      <circle cx="10" cy="4.5" r="1.5" />
      <circle cx="6" cy="11.5" r="1.5" />
    </>
  )
export const PaletteIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <path d="M8 2a6 6 0 0 0 0 12c.8 0 1.3-.6 1.3-1.3 0-.4-.2-.7-.4-1-.2-.3-.4-.6-.4-1 0-.7.6-1.2 1.3-1.2H11a3 3 0 0 0 3-3C14 4.4 11.3 2 8 2z" />
      <circle cx="5" cy="7" r=".6" fill="currentColor" />
      <circle cx="7.3" cy="4.7" r=".6" fill="currentColor" />
      <circle cx="10.3" cy="5.2" r=".6" fill="currentColor" />
    </>
  )
export const UserIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <circle cx="8" cy="5.5" r="2.75" />
      <path d="M2.75 14c.6-2.6 2.7-4.25 5.25-4.25s4.65 1.65 5.25 4.25" />
    </>
  )
export const CodeIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(size, <path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5" />)
export const CommitIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <circle cx="8" cy="8" r="2.5" />
      <path d="M1.5 8h4M10.5 8h4" />
    </>
  )
export const DownloadIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <path d="M8 2.5v8M4.75 7.5 8 10.75l3.25-3.25" />
      <path d="M2.5 13.5h11" />
    </>
  )
export const SearchIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3 3" />
    </>
  )
export const CloseIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(size, <path d="M4 4l8 8M12 4l-8 8" />)
