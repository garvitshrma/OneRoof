// The invisible layer behind the quick tab: any click on it closes the tab
export default function CatchApp(): React.JSX.Element {
  const close = (): void => window.oneroof.quick.hide()
  return (
    <div
      className="catch-zone"
      onMouseDown={close}
      onContextMenu={(e) => {
        e.preventDefault()
        close()
      }}
    />
  )
}
