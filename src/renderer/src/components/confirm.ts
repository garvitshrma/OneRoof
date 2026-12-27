import { create } from 'zustand'

// Ask before something can't be undone, in oneroof's own dialog.
// Use: if (await confirmDialog({ title, body, confirmLabel, danger: true })) { … }
export type ConfirmAsk = {
  title: string
  body?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}
type State = { ask: (ConfirmAsk & { resolve: (yes: boolean) => void }) | null }
export const useConfirm = create<State>(() => ({ ask: null }))

export function confirmDialog(ask: ConfirmAsk): Promise<boolean> {
  return new Promise((resolve) => {
    useConfirm.getState().ask?.resolve(false) // only one at a time
    useConfirm.setState({ ask: { ...ask, resolve } })
  })
}
