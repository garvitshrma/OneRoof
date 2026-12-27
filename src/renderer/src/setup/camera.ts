// Lets non-React code (setup, the checklist) move the canvas view, so people
// see blocks appear and see which block is working. The canvas provides it.

export type Camera = {
  focus: (blockId: string, opts?: { zoom?: number; duration?: number }) => void
  fitAll: () => void
}

let camera: Camera | null = null

export function bindCamera(c: Camera): () => void {
  camera = c
  return () => {
    if (camera === c) camera = null
  }
}

const reducedMotion = (): boolean =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

export function focusBlock(blockId: string, opts?: { zoom?: number; duration?: number }): void {
  camera?.focus(blockId, reducedMotion() ? { ...opts, duration: 0 } : opts)
}

export function fitAll(): void {
  camera?.fitAll()
}

export const pause = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, reducedMotion() ? Math.min(ms, 80) : ms))
