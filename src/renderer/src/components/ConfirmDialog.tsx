import { useEffect, useRef } from 'react'
import { useConfirm } from './confirm'

// oneroof's own confirm dialog, in place of the system's plain box (see confirm.ts)
export function ConfirmHost(): React.JSX.Element | null {
  const ask = useConfirm((s) => s.ask)
  const cancelBtn = useRef<HTMLButtonElement>(null)

  const answer = (yes: boolean): void => {
    ask?.resolve(yes)
    useConfirm.setState({ ask: null })
  }

  useEffect(() => {
    if (!ask) return
    // Focus the safe choice first, so Enter never deletes by accident
    cancelBtn.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        ask.resolve(false)
        useConfirm.setState({ ask: null })
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [ask])

  if (!ask) return null
  return (
    <div className="confirm-backdrop" onMouseDown={() => answer(false)}>
      <div
        className="confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby={ask.body ? 'confirm-body' : undefined}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 id="confirm-title">{ask.title}</h2>
        {ask.body && <p id="confirm-body">{ask.body}</p>}
        <div className="confirm-actions">
          <button ref={cancelBtn} className="btn btn--secondary" onClick={() => answer(false)}>
            {ask.cancelLabel ?? 'Cancel'}
          </button>
          <button
            className={`btn ${ask.danger ? 'btn--danger' : 'btn--primary'}`}
            onClick={() => answer(true)}
          >
            {ask.confirmLabel ?? 'OK'}
          </button>
        </div>
      </div>
    </div>
  )
}
