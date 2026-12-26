import { create } from 'zustand'

// The AI chat: messages, the plans inside them, and the permission mode.

export type Mode = 'plan' | 'ask' | 'auto-canvas' | 'auto'

export const MODES: Array<{ id: Mode; label: string; hint: string }> = [
  { id: 'plan', label: 'Plan only', hint: 'The AI shows a plan. Nothing runs.' },
  { id: 'ask', label: 'Ask first', hint: 'You approve every plan before it runs.' },
  {
    id: 'auto-canvas',
    label: 'Auto canvas',
    hint: 'Blocks and lines happen right away. Pushes, deploys and keys wait for you.'
  },
  {
    id: 'auto',
    label: 'Full auto',
    hint: 'Everything runs. Deleting keys or making a repo public still asks.'
  }
]

export type StepStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped'
export type Step = {
  name: string
  input: Record<string, unknown>
  kind: 'canvas' | 'world'
  label: string
  status: StepStatus
  error?: string
}
export type PlanState = 'proposed' | 'waiting' | 'running' | 'done' | 'failed' | 'rejected'
export type Plan = { steps: Step[]; state: PlanState; approved: boolean }
export type ChatItem = {
  id: string
  role: 'user' | 'assistant'
  text: string
  plan?: Plan
  error?: boolean
}

type AiState = { items: ChatItem[]; thinking: boolean; mode: Mode; open: boolean }

function savedMode(): Mode {
  try {
    const m = localStorage.getItem('oneroof.aiMode') as Mode | null
    return m && MODES.some((x) => x.id === m) ? m : 'ask'
  } catch {
    return 'ask'
  }
}

export const useAi = create<AiState>(() => ({
  items: [],
  thinking: false,
  mode: savedMode(),
  open: false
}))

let counter = 0
export function addItem(item: Omit<ChatItem, 'id'>): string {
  const id = `m${Date.now()}-${counter++}`
  useAi.setState((s) => ({ items: [...s.items, { ...item, id }] }))
  return id
}

export function updatePlan(itemId: string, change: (plan: Plan) => Plan): void {
  useAi.setState((s) => ({
    items: s.items.map((it) =>
      it.id === itemId && it.plan ? { ...it, plan: change(it.plan) } : it
    )
  }))
}

export function getPlan(itemId: string): Plan | undefined {
  return useAi.getState().items.find((it) => it.id === itemId)?.plan
}

export function setMode(mode: Mode): void {
  useAi.setState({ mode })
  try {
    localStorage.setItem('oneroof.aiMode', mode)
  } catch {
    // storage unavailable: the mode just won't be remembered
  }
}

export const setOpen = (open: boolean): void => useAi.setState({ open })
