import { create } from 'zustand'

// What each block is doing right now, keyed by block id. One shared place,
// so a block shows the same progress whether its button, the AI or (later)
// MCP started the work. Live only: never saved with the canvas.
export type Run =
  | { status: 'running'; message: string; logs: string[] }
  | { status: 'done'; at: number; detail?: string }
  | { status: 'error'; at: number; message: string; code?: string }

type RunsState = {
  runs: Record<string, Run | undefined>
  notes: Record<string, string | undefined> // extra one-line info for a block
  fastUntil: Record<string, number | undefined> // poll this block closely until then
}

export const useRuns = create<RunsState>(() => ({ runs: {}, notes: {}, fastUntil: {} }))

// Read from React: re-renders only when THIS block's run changes
export const useRun = (blockId: string): Run | undefined => useRuns((s) => s.runs[blockId])
export const useNote = (blockId: string): string | undefined => useRuns((s) => s.notes[blockId])

// Write from anywhere (commands, progress listeners)
export function setRun(blockId: string, run: Run | undefined): void {
  useRuns.setState((s) => ({ runs: { ...s.runs, [blockId]: run } }))
}
export function setNote(blockId: string, note: string | undefined): void {
  useRuns.setState((s) => ({ notes: { ...s.notes, [blockId]: note } }))
}
export function watchClosely(blockId: string, ms: number): void {
  useRuns.setState((s) => ({ fastUntil: { ...s.fastUntil, [blockId]: Date.now() + ms } }))
}
export function isRunning(blockId: string): boolean {
  return useRuns.getState().runs[blockId]?.status === 'running'
}
