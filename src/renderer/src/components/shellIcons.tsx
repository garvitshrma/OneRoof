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
export const GearIcon = ({ size = 16 }: P): React.JSX.Element =>
  svg(
    size,
    <>
      <circle cx="8" cy="8" r="2.25" />
      <path d="M8 1.75v1.5M8 12.75v1.5M14.25 8h-1.5M3.25 8h-1.5M12.4 3.6l-1.06 1.06M4.66 11.34 3.6 12.4M12.4 12.4l-1.06-1.06M4.66 4.66 3.6 3.6" />
    </>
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
