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

// oneroof's AI chat: a speech bubble
export const ChatIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <path d="M3 3.5h10a1.5 1.5 0 0 1 1.5 1.5v5.5A1.5 1.5 0 0 1 13 12H8l-3.2 2.4V12H3a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 3 3.5z" />
      <path d="M5.5 8h.01M8 8h.01M10.5 8h.01" strokeWidth="1.8" />
    </>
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

// The Claude logo, from Font Awesome Free 7.3.1 (fontawesome.com, icons CC BY 4.0,
// Copyright 2026 Fonticons, Inc.). The logo is a trademark of Anthropic; used
// unchanged, only on the button that opens the user's Claude Code.
export const ClaudeIcon = ({ size = 16 }: P): React.JSX.Element => (
  <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true">
    <path
      fill="currentColor"
      d="M100.4 340.5l100.7-56.5 1.7-4.9-1.7-2.7-4.9 0-16.8-1-57.5-1.6-49.9-2.1-48.3-2.6-12.2-2.6-11.4-15 1.2-7.5 10.2-6.9 14.7 1.3c18.9 1.3 45.9 3.1 81 5.6l35.2 2.1 52.2 5.4 8.3 0 1.2-3.4-2.8-2.1-2.2-2.1-50.3-34.1-54.4-36-28.5-20.7-15.4-10.5-7.8-9.8-3.4-21.5 14-15.4 18.8 1.3 4.8 1.3 19 14.7 40.7 31.5 53.1 39.1 7.8 6.5 3.1-2.2 .4-1.6-3.5-5.8-28.9-52.2-30.8-53.1-13.7-22-3.6-13.2c-1.3-5.4-2.2-10-2.2-15.5l15.9-21.6 8.8-2.8 21.2 2.8 8.9 7.8 13.2 30.2 21.4 47.5 33.2 64.6 9.7 19.2 5.2 17.8 1.9 5.4 3.4 0 0-3.1 2.7-36.4 5-44.7 4.9-57.5 1.7-16.2 8-19.4 15.9-10.5 12.4 5.9 10.2 14.7-1.4 9.5-6.1 39.5-11.9 61.9-7.8 41.5 4.5 0 5.2-5.2 21-27.8 35.2-44.1 15.5-17.5 18.1-19.3 11.6-9.2 22 0 16.2 24.1-7.3 24.9-22.7 28.7-18.8 24.4-27 36.3-16.8 29 1.6 2.3 4-.4 60.9-13 32.9-5.9 39.3-6.7 17.8 8.3 1.9 8.4-7 17.2-42 10.4-49.2 9.8-73.3 17.3-.9 .7 1 1.3 33 3.1 14.1 .8 34.6 0 64.4 4.8 16.8 11.1 10.1 13.6-1.7 10.4-25.9 13.2c-15.5-3.7-54.4-12.9-116.6-27.7l-28-7-3.9 0 0 2.3 23.3 22.8 42.7 38.6 53.5 49.8 2.7 12.3-6.9 9.7-7.3-1-47-35.4-18.1-15.9-41.1-34.6-2.7 0 0 3.6 9.5 13.9 50 75.2 2.6 23-3.6 7.5-13 4.5-14.2-2.6-29.3-41.1-30.2-46.3-24.4-41.5-3 1.7-14.4 154.8-6.7 7.9-15.5 5.9-13-9.8-6.9-15.9 6.9-31.5 8.3-41.1 6.7-32.7 6.1-40.6 3.6-13.5-.2-.9-3 .4-30.6 42-46.5 62.9-36.8 39.4-8.8 3.5-15.3-7.9 1.4-14.1 8.5-12.6 50.9-64.8 30.7-40.2 19.8-23.2-.1-3.4-1.2 0-135.3 87.8-24.1 3.1-10.4-9.7 1.3-15.9 4.9-5.2 40.7-28-.1 .1 0 .1z"
    />
  </svg>
)

// The terminal: a window with a prompt
export const TerminalIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
      <path d="M4.75 6.25 7 8.25l-2.25 2M8.5 10.5h3" />
    </>
  )

// The Changes panel: a page with a plus and a minus
export const ChangesIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <path d="M4 1.75h5.25L12.5 5v8.25a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2.75a1 1 0 0 1 1-1z" />
      <path d="M9 1.75V5.25h3.5M7.75 6.75v3.5M6 8.5h3.5M6 12h3.5" />
    </>
  )
