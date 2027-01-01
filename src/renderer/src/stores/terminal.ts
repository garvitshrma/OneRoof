import { create } from 'zustand'

// Whether the terminal drawer is showing, and how tall it is (the terminals
// keep running when it's closed)
type TerminalUi = {
  open: boolean
  height: number
  setOpen: (open: boolean) => void
  setHeight: (height: number) => void
}

const SAVED = 'oneroof.terminal-h'
const saved = (): number => {
  try {
    const n = Number(localStorage.getItem(SAVED))
    return Number.isFinite(n) && n >= 140 ? n : 190
  } catch {
    return 190
  }
}

export const useTerminal = create<TerminalUi>((set) => ({
  open: false,
  height: saved(),
  setOpen: (open) => set({ open }),
  setHeight: (height) => {
    try {
      localStorage.setItem(SAVED, String(Math.round(height)))
    } catch {
      // storage unavailable: the height resets next time, that's fine
    }
    set({ height })
  }
}))

export const setTerminalOpen = (open: boolean): void => useTerminal.getState().setOpen(open)
export const toggleTerminal = (): void => setTerminalOpen(!useTerminal.getState().open)
