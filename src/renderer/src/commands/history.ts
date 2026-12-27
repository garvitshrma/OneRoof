// Undo / redo. Every undoable change becomes a Step on the undo stack.

export type Step = {
  label: string
  undo: () => void
  redo: () => void | Promise<void>
}

const LIMIT = 100

// Tiny subscription so React can show undo/redo state and the activity list
let version = 0
const listeners = new Set<() => void>()
function changed(): void {
  version++
  listeners.forEach((l) => l())
}
export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const historyVersion = (): number => version
export const recentSteps = (n = 30): string[] =>
  undoStack
    .slice(-n)
    .map((s) => s.label)
    .reverse()
const undoStack: Step[] = []
const redoStack: Step[] = []

let group: Step[] | null = null // steps being merged into one (see grouped)
let collecting: Step[] | null = null // steps produced while redoing

function combine(label: string, steps: Step[]): Step {
  return {
    label,
    undo: () => [...steps].reverse().forEach((s) => s.undo()), // last done, first undone
    redo: async () => {
      for (const s of steps) await s.redo()
    }
  }
}

export function record(step: Step): void {
  if (collecting) return void collecting.push(step)
  if (group) return void group.push(step)
  undoStack.push(step)
  if (undoStack.length > LIMIT) undoStack.shift()
  redoStack.length = 0 // a new change makes the old "future" invalid
  changed()
}

// Run several commands as ONE undo step (e.g. deleting a block and its lines)
export async function grouped<T>(label: string, fn: () => Promise<T>): Promise<T> {
  if (group) return fn() // already inside a group: join it
  group = []
  try {
    return await fn()
  } finally {
    const steps = group
    group = null
    if (steps.length === 1) record(steps[0])
    else if (steps.length > 1) record(combine(label, steps))
  }
}

// Each project canvas has its own history: switching starts fresh
export function clearHistory(): void {
  undoStack.length = 0
  redoStack.length = 0
  group = null
  collecting = null
  changed()
}

export function undo(): string | null {
  const step = undoStack.pop()
  if (!step) return null
  step.undo()
  redoStack.push(step)
  changed()
  return step.label
}

export async function redo(): Promise<string | null> {
  const step = redoStack.pop()
  if (!step) return null
  // Redoing runs the commands again, which hands back fresh undo functions
  const fresh: Step[] = []
  collecting = fresh
  try {
    await step.redo()
  } finally {
    collecting = null
  }
  undoStack.push({ ...combine(step.label, fresh), redo: step.redo })
  changed()
  return step.label
}

export const canUndo = (): boolean => undoStack.length > 0
export const canRedo = (): boolean => redoStack.length > 0
