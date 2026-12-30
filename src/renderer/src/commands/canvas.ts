import { z } from 'zod'
import type { Edge, Node, XYPosition } from '@xyflow/react'
import { defineCommand, type CanvasCtx } from './core'

export const BLOCK_TYPES = ['code', 'github', 'vercel', 'render', 'secrets'] as const
export type BlockType = (typeof BLOCK_TYPES)[number]

export const BLOCK_LABEL: Record<BlockType, string> = {
  code: 'Code',
  github: 'GitHub',
  vercel: 'Vercel',
  render: 'Render',
  secrets: 'Secrets'
}

// Which block may plug into which. The AI can only make lines that make sense.
const CAN_CONNECT: Record<BlockType, BlockType[]> = {
  code: ['github', 'secrets'],
  github: ['vercel', 'render'],
  secrets: ['vercel', 'render'],
  vercel: [],
  render: ['vercel'] // backend -> website: oneroof tells the website where the backend is
}

// Fields a command may change, per block type. Everything else (repo URL,
// project id...) is written only by the block itself after real work succeeds.
const EDITABLE: Partial<Record<BlockType, Record<string, z.ZodType>>> = {
  github: {
    repoName: z.string().max(100),
    description: z.string().max(350),
    visibility: z.enum(['private', 'public']),
    commitMessage: z.string().max(500)
  },
  vercel: {
    projectName: z.string().max(100),
    // The website's folder inside the repo ("" for the top), like "bitefy-frontend"
    rootDir: z
      .string()
      .max(200)
      .regex(/^(?!\/)(?!.*\.\.)[\w./-]*$/, 'A folder inside the project')
  },
  render: {
    serviceName: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/i, 'Use letters, numbers and -'),
    rootDir: z.string().max(200),
    runtime: z.enum(['node', 'python']),
    buildCommand: z.string().max(300),
    startCommand: z.string().max(300)
  }
}

const position = z.object({ x: z.number(), y: z.number() })
const blockId = z.string().min(1).describe('Block id, e.g. "github-1"')

function findBlock(ctx: CanvasCtx, id: string): Node {
  const node = ctx.getNodes().find((n) => n.id === id)
  if (!node) throw new Error(`There is no block "${id}" on the canvas`)
  return node
}

function nameOf(node: Node): string {
  return BLOCK_LABEL[node.type as BlockType] ?? node.type ?? node.id
}

function newId(type: BlockType, ctx: CanvasCtx): string {
  const taken = new Set(ctx.getNodes().map((n) => n.id))
  let n = 1
  while (taken.has(`${type}-${n}`)) n++
  return `${type}-${n}`
}

// Simple placement: to the right of everything that's there
function freeSpot(ctx: CanvasCtx): XYPosition {
  const nodes = ctx.getNodes()
  if (nodes.length === 0) return { x: 80, y: 200 }
  const right = Math.max(...nodes.map((n) => n.position.x))
  return { x: right + 380, y: 200 }
}

function removeBlockAndLines(ctx: CanvasCtx, id: string): void {
  ctx.setNodes((ns) => ns.filter((n) => n.id !== id))
  ctx.setEdges((es) => es.filter((e) => e.source !== id && e.target !== id))
}

export const addBlock = defineCommand({
  name: 'canvas.addBlock',
  kind: 'canvas',
  summary: 'Add a new block to the canvas. Returns its id.',
  input: z.object({
    type: z.enum(BLOCK_TYPES),
    position: position.optional(),
    id: z.string().optional()
  }),
  describe: (i) => `Add a ${BLOCK_LABEL[i.type]} block`,
  run: (i, ctx) => {
    const id = i.id ?? newId(i.type, ctx)
    if (ctx.getNodes().some((n) => n.id === id)) throw new Error(`"${id}" already exists`)
    const at = i.position ?? freeSpot(ctx)
    ctx.setNodes((ns) => [...ns, { id, type: i.type, position: at, data: {} }])
    return {
      output: { blockId: id },
      undo: () => removeBlockAndLines(ctx, id),
      redoInput: { ...i, id, position: at }
    }
  }
})

export const removeBlock = defineCommand({
  name: 'canvas.removeBlock',
  kind: 'canvas',
  summary: 'Remove a block and every line attached to it.',
  input: z.object({ blockId }),
  describe: (i) => `Remove ${i.blockId}`,
  run: (i, ctx) => {
    const node = findBlock(ctx, i.blockId)
    const lines = ctx.getEdges().filter((e) => e.source === node.id || e.target === node.id)
    removeBlockAndLines(ctx, node.id)
    return {
      output: null,
      undo: () => {
        ctx.setNodes((ns) => [...ns, node])
        ctx.setEdges((es) => [...es, ...lines])
      }
    }
  }
})

export const connect = defineCommand({
  name: 'canvas.connect',
  kind: 'canvas',
  summary:
    'Draw a line from one block to another. Allowed: code→github, code→secrets, github→vercel, github→render, secrets→vercel, secrets→render, render→vercel (website uses the backend).',
  input: z.object({ from: blockId, to: blockId }),
  describe: (i) => `Connect ${i.from} to ${i.to}`,
  run: (i, ctx) => {
    const from = findBlock(ctx, i.from)
    const to = findBlock(ctx, i.to)
    const allowed = CAN_CONNECT[from.type as BlockType] ?? []
    if (!allowed.includes(to.type as BlockType)) {
      throw new Error(`A ${nameOf(from)} block can't connect to a ${nameOf(to)} block`)
    }
    const edges = ctx.getEdges()
    if (edges.some((e) => e.source === from.id && e.target === to.id)) {
      return { output: null } // already connected: nothing to do (idempotent)
    }
    // Each block takes at most one input of each type (one repo per Vercel project)
    const nodes = ctx.getNodes()
    const clash = edges.find(
      (e) => e.target === to.id && nodes.find((n) => n.id === e.source)?.type === from.type
    )
    if (clash) throw new Error(`${to.id} is already connected to ${clash.source}`)

    const edge: Edge = { id: `e-${from.id}-${to.id}`, source: from.id, target: to.id }
    ctx.setEdges((es) => [...es, edge])
    return {
      output: { edgeId: edge.id },
      undo: () => ctx.setEdges((es) => es.filter((e) => e.id !== edge.id))
    }
  }
})

export const disconnect = defineCommand({
  name: 'canvas.disconnect',
  kind: 'canvas',
  summary: 'Remove the line between two blocks.',
  input: z.object({ from: blockId, to: blockId }),
  describe: (i) => `Disconnect ${i.from} from ${i.to}`,
  run: (i, ctx) => {
    const line = ctx.getEdges().find((e) => e.source === i.from && e.target === i.to)
    if (!line) return { output: null }
    ctx.setEdges((es) => es.filter((e) => e.id !== line.id))
    return { output: null, undo: () => ctx.setEdges((es) => [...es, line]) }
  }
})

export const moveBlock = defineCommand({
  name: 'canvas.moveBlock',
  kind: 'canvas',
  summary: 'Move a block to a position on the canvas.',
  input: z.object({ blockId, position }),
  describe: (i) => `Move ${i.blockId}`,
  run: (i, ctx) => {
    const before = findBlock(ctx, i.blockId).position
    const place = (p: XYPosition) => (): void =>
      ctx.setNodes((ns) => ns.map((n) => (n.id === i.blockId ? { ...n, position: p } : n)))
    place(i.position)()
    return { output: null, undo: place(before) }
  }
})

export const setField = defineCommand({
  name: 'canvas.setField',
  kind: 'canvas',
  summary:
    'Fill in a field on a block. github: repoName, description, visibility ("private"|"public"), commitMessage. vercel: projectName, rootDir (the folder of the website inside the repo, "" for the top). render: serviceName, rootDir, runtime ("node"|"python"), buildCommand, startCommand.',
  input: z.object({ blockId, field: z.string(), value: z.union([z.string(), z.boolean()]) }),
  describe: (i) => `Set ${i.field} on ${i.blockId}`,
  run: (i, ctx) => {
    const node = findBlock(ctx, i.blockId)
    const schema = EDITABLE[node.type as BlockType]?.[i.field]
    if (!schema) throw new Error(`"${i.field}" can't be changed on a ${nameOf(node)} block`)
    const value = schema.parse(i.value)
    const before = (node.data as Record<string, unknown>)[i.field]
    const write = (v: unknown) => (): void =>
      ctx.setNodes((ns) =>
        ns.map((n) => (n.id === node.id ? { ...n, data: { ...n.data, [i.field]: v } } : n))
      )
    write(value)()
    return { output: null, undo: write(before) }
  }
})

// Point a Code block at a folder. Only folders the user already chose in the
// system folder picker are accepted (main keeps that list), so neither a typo
// nor the AI can reach any other folder on the computer.
export const setFolder = defineCommand({
  name: 'canvas.setFolder',
  kind: 'canvas',
  summary: 'Point a Code block at a folder the user has already chosen in oneroof.',
  input: z.object({ blockId, folderPath: z.string().min(1) }),
  describe: (i) => `Use the folder ${i.folderPath.split(/[\\/]/).pop()}`,
  run: async (i, ctx) => {
    const node = findBlock(ctx, i.blockId)
    if (node.type !== 'code') throw new Error(`"${i.blockId}" is not a Code block`)
    const info = await window.oneroof.folderInfo(i.folderPath)
    if (!info.allowed) throw new Error('Choose this folder with the folder picker first')
    const d = node.data as { folderPath?: string; projectName?: string }
    const before = { folderPath: d.folderPath, projectName: d.projectName }
    const after = {
      folderPath: i.folderPath,
      projectName: i.folderPath.split(/[\\/]/).filter(Boolean).pop() ?? i.folderPath,
      isGitRepo: info.isGitRepo,
      folderMissing: !info.exists,
      needsRepick: false
    }
    const write = (patch: Record<string, unknown>) => (): void =>
      ctx.setNodes((ns) =>
        ns.map((n) => (n.id === node.id ? { ...n, data: { ...n.data, ...patch } } : n))
      )
    write(after)()
    return { output: null, undo: write(before) }
  }
})

export const canvasCommands = {
  'canvas.addBlock': addBlock,
  'canvas.removeBlock': removeBlock,
  'canvas.connect': connect,
  'canvas.disconnect': disconnect,
  'canvas.moveBlock': moveBlock,
  'canvas.setField': setField,
  'canvas.setFolder': setFolder
}
