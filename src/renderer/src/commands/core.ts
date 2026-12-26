import type { z } from 'zod'
import type { Edge, Node } from '@xyflow/react'

// What a command is allowed to touch on the canvas. The canvas component
// provides this once it mounts (see bindCanvas), so commands never depend on React.
export type CanvasCtx = {
  getNodes: () => Node[]
  getEdges: () => Edge[]
  setNodes: (update: (nodes: Node[]) => Node[]) => void
  setEdges: (update: (edges: Edge[]) => Edge[]) => void
}

// What running a command hands back
export type Done<Out> = {
  output: Out
  // How to reverse it. Only canvas commands have this: you can't un-push a commit.
  undo?: () => void
  // Input to use for redo, if it differs (e.g. the id addBlock picked)
  redoInput?: unknown
}

export type CommandDef<In extends z.ZodType = z.ZodType, Out = unknown> = {
  name: string
  // canvas = local, instant, undoable. world = touches real services, needs approval.
  kind: 'canvas' | 'world'
  // One line for the AI: when to use this command
  summary: string
  input: In
  // Human sentence for this exact call, shown in history and in the AI's plan
  describe: (input: z.output<In>) => string
  run: (input: z.output<In>, ctx: CanvasCtx) => Done<Out> | Promise<Done<Out>>
}

export function defineCommand<In extends z.ZodType, Out>(
  def: CommandDef<In, Out>
): CommandDef<In, Out> {
  return def
}

let canvas: CanvasCtx | null = null

export function bindCanvas(ctx: CanvasCtx): () => void {
  canvas = ctx
  return () => {
    if (canvas === ctx) canvas = null
  }
}

export function getCanvas(): CanvasCtx {
  if (!canvas) throw new Error('The canvas is not ready yet')
  return canvas
}
