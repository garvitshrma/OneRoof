import { create } from 'zustand'

// Whether the terminal drawer is showing, and how tall it is (the terminals
// keep running when it's closed)
type TerminalUi = {
  open: boolean
  height: number
  bar: boolean // keep the small bar showing while it's closed (Settings)
  setOpen: (open: boolean) => void
  setHeight: (height: number) => void
  setBar: (bar: boolean) => void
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

const BAR = 'oneroof.terminal-bar'
const savedBar = (): boolean => {
  try {
    return localStorage.getItem(BAR) === '1'
  } catch {
    return false
  }
}

export const useTerminal = create<TerminalUi>((set) => ({
  open: false,
  height: saved(),
  bar: savedBar(),
  setBar: (bar) => {
    try {
      localStorage.setItem(BAR, bar ? '1' : '0')
    } catch {
      // storage unavailable: back to hidden next time, that's fine
    }
    set({ bar })
  },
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
