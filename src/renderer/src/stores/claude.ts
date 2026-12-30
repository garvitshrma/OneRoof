import { create } from 'zustand'

// Whether the Claude panel is showing (Claude keeps running when it's hidden)
type ClaudeUi = { open: boolean; setOpen: (open: boolean) => void }

export const useClaude = create<ClaudeUi>((set) => ({
  open: false,
  setOpen: (open) => set({ open })
}))

export const setClaudeOpen = (open: boolean): void => useClaude.getState().setOpen(open)
