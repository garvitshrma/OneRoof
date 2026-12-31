import { create } from 'zustand'

// Whether the Changes panel is showing
type ChangesUi = { open: boolean; setOpen: (open: boolean) => void }

export const useChanges = create<ChangesUi>((set) => ({
  open: false,
  setOpen: (open) => set({ open })
}))

export const setChangesOpen = (open: boolean): void => useChanges.getState().setOpen(open)
