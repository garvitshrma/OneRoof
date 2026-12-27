import { z } from 'zod'
import type { Node } from '@xyflow/react'
import { defineCommand, type CanvasCtx } from './core'
import { isRunning, setNote, setRun, useRuns, watchClosely } from '../stores/runs'
import { run } from './index'

// World commands touch real services (GitHub, Vercel, your files).
// They have no undo, and the AI will always need your approval to run them.

export const cleanError = (err: unknown, fallback = 'Something went wrong'): string =>
  err instanceof Error
    ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : fallback

const blockId = z.string().min(1).describe('Block id, e.g. "github-1"')

function block(ctx: CanvasCtx, id: string, type: string): Node {
  const node = ctx.getNodes().find((n) => n.id === id)
  if (!node) throw new Error(`There is no block "${id}" on the canvas`)
  if (node.type !== type) throw new Error(`"${id}" is not a ${type} block`)
  return node
}

// The block of a given type plugged into this block's left side (or right side)
function upstream(ctx: CanvasCtx, id: string, type: string): { node: Node; edgeId: string } | null {
  const nodes = ctx.getNodes()
  for (const e of ctx.getEdges()) {
    if (e.target !== id) continue
    const node = nodes.find((n) => n.id === e.source)
    if (node?.type === type) return { node, edgeId: e.id }
  }
  return null
}
function downstream(ctx: CanvasCtx, id: string, type: string): Node[] {
  const nodes = ctx.getNodes()
  return ctx
    .getEdges()
    .filter((e) => e.source === id)
    .map((e) => nodes.find((n) => n.id === e.target))
    .filter((n): n is Node => n?.type === type)
}

// Results of real work, written by commands. Not undoable: the work happened.
function patchData(ctx: CanvasCtx, id: string, patch: Record<string, unknown>): void {
  ctx.setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)))
}
function setLine(ctx: CanvasCtx, edgeId: string, className: string): void {
  ctx.setEdges((es) => es.map((e) => (e.id === edgeId ? { ...e, className } : e)))
}

// Lock + progress + error handling, the same for every world command
async function work<T>(id: string, start: string, fn: () => Promise<T>): Promise<T> {
  if (isRunning(id)) throw new Error(`${id} is already busy. Wait for it to finish.`)
  setRun(id, { status: 'running', message: start, logs: [] })
  try {
    return await fn()
  } catch (err) {
    const message = cleanError(err)
    setRun(id, { status: 'error', at: Date.now(), message, code: message.split(' ')[0] })
    throw new Error(message, { cause: err })
  }
}
const done = (id: string, detail?: string): void =>
  setRun(id, { status: 'done', at: Date.now(), detail })

// Live progress from the main process, routed to the right block
let listening = false
export function listenForProgress(): void {
  if (listening) return
  listening = true
  window.oneroof.github.onPushProgress((u) =>
    setRun(u.nodeId, { status: 'running', message: u.message, logs: [] })
  )
  window.oneroof.vercel.onDeployProgress((u) => {
    const prev = useRuns.getState().runs[u.nodeId]
    const keep = prev?.status === 'running' ? prev.logs : []
    setRun(u.nodeId, {
      status: 'running',
      message: u.message,
      logs: u.logs?.length ? u.logs : keep
    })
  })
}

// ───────────── GitHub ─────────────

export const githubPush = defineCommand({
  name: 'github.push',
  kind: 'world',
  summary:
    "Push the connected Code block's folder to GitHub (creates the repo the first time). Needs a repoName on the block. Optionally give a short commit message saying what changed.",
  input: z.object({ blockId, message: z.string().max(500).optional() }),
  describe: (i) => `Push to GitHub (${i.blockId})`,
  run: async (i, ctx) => {
    const gh = block(ctx, i.blockId, 'github')
    const data = gh.data as {
      repoName?: string
      description?: string
      visibility?: string
      commitMessage?: string
    }
    const message = (i.message ?? data.commitMessage ?? '').trim() || undefined
    const code = upstream(ctx, gh.id, 'code')
    const folderPath = (code?.node.data as { folderPath?: string } | undefined)?.folderPath
    if (!code) throw new Error('Connect a Code block to this GitHub block first')
    if (!folderPath) throw new Error('Choose a folder in the Code block first')
    if (!data.repoName) throw new Error('Give the GitHub block a repo name first')

    const result = await work(gh.id, 'Starting…', () =>
      window.oneroof.github.push({
        nodeId: gh.id,
        folderPath,
        repoName: data.repoName!,
        description: data.description,
        visibility: data.visibility === 'public' ? 'public' : 'private',
        message
      })
    )
    // The message was for this push only: clear the box
    patchData(ctx, gh.id, {
      repoUrl: result.repoUrl,
      repoFullName: result.fullName,
      commitMessage: ''
    })
    patchData(ctx, code.node.id, { isGitRepo: true })
    setLine(ctx, code.edgeId, 'edge--live')
    const n = result.filesChanged
    done(
      gh.id,
      n > 0
        ? `Pushed ${n} file${n === 1 ? '' : 's'}${message ? `: "${message.split('\n')[0]}"` : ''}`
        : 'Already up to date'
    )

    // Make sure Vercel actually deploys THIS commit
    for (const v of downstream(ctx, gh.id, 'vercel')) {
      followPush(ctx, v.id, result.branch, result.commitSha)
    }
    return { output: { repoUrl: result.repoUrl, filesChanged: n } }
  }
})

// Reconciliation: Vercel normally deploys a push by itself. Watch closely for
// 3 minutes; if it hasn't picked up this commit after 25s, deploy it ourselves.
function followPush(ctx: CanvasCtx, vercelId: string, branch: string, commitSha: string): void {
  setNote(vercelId, undefined)
  watchClosely(vercelId, 3 * 60 * 1000)
  setTimeout(async () => {
    const node = ctx.getNodes().find((n) => n.id === vercelId)
    const projectId = (node?.data as { projectId?: string } | undefined)?.projectId
    if (!projectId || isRunning(vercelId)) return
    try {
      const d = await window.oneroof.vercel.latestDeployment(projectId)
      if (d?.commitSha === commitSha) return // Vercel picked it up
    } catch {
      // can't check right now: deploy anyway
    }
    setNote(vercelId, "Vercel didn't start a deploy for your push, so oneroof started it.")
    await run('vercel.deploy', { blockId: vercelId, branch, commitSha }).catch(() => {})
  }, 25_000)
}

// ───────────── Vercel ─────────────

export const vercelDeploy = defineCommand({
  name: 'vercel.deploy',
  kind: 'world',
  summary:
    'Deploy the repo of the connected GitHub block to Vercel (creates the project the first time). Also use it to redeploy after keys change.',
  input: z.object({
    blockId,
    branch: z.string().optional(),
    commitSha: z.string().optional()
  }),
  describe: (i) => `Deploy to Vercel (${i.blockId})`,
  run: async (i, ctx) => {
    const v = block(ctx, i.blockId, 'vercel')
    const data = v.data as { projectName?: string }
    const gh = upstream(ctx, v.id, 'github')
    const repoFullName = (gh?.node.data as { repoFullName?: string } | undefined)?.repoFullName
    if (!gh) throw new Error('Connect a GitHub block to this Vercel block first')
    if (!repoFullName) throw new Error('Push to GitHub first')
    if (!data.projectName) throw new Error('Give the Vercel block a project name first')

    const commit = i.branch && i.commitSha ? { branch: i.branch, commitSha: i.commitSha } : {}
    const result = await work(v.id, 'Starting…', () =>
      window.oneroof.vercel.deploy({
        nodeId: v.id,
        projectName: data.projectName!,
        repoFullName,
        ...commit
      })
    )
    patchData(ctx, v.id, {
      projectId: result.projectId,
      projectName: result.projectName,
      url: result.url
    })
    setLine(ctx, gh.edgeId, 'edge--live')
    done(v.id)
    watchClosely(v.id, 60 * 1000)
    return { output: { url: result.url } }
  }
})

// ───────────── Secrets ─────────────
// The AI can name keys and trigger syncs. Values stay in the main process.

function secretsTargets(
  ctx: CanvasCtx,
  id: string
): { folder?: string; projectId?: string; vercelId?: string } {
  block(ctx, id, 'secrets')
  const code = upstream(ctx, id, 'code')
  const vercel = downstream(ctx, id, 'vercel')[0]
  return {
    folder: (code?.node.data as { folderPath?: string } | undefined)?.folderPath,
    projectId: (vercel?.data as { projectId?: string } | undefined)?.projectId,
    vercelId: vercel?.id
  }
}

const keyName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Use letters, numbers and _ only, like STRIPE_KEY')

export const secretsSet = defineCommand({
  name: 'secrets.set',
  kind: 'world',
  summary: "Add or change a key in the project's .env file.",
  input: z.object({ blockId, key: keyName, value: z.string() }),
  describe: (i) => `Save ${i.key} to .env`,
  run: async (i, ctx) => {
    const { folder } = secretsTargets(ctx, i.blockId)
    if (!folder) throw new Error('Connect a Code block to this Secrets block first')
    await work(i.blockId, `Saving ${i.key}…`, () =>
      window.oneroof.secrets.set(folder, i.key, i.value)
    )
    done(i.blockId, `Added ${i.key} to your .env`)
    return { output: null }
  }
})

export const secretsSync = defineCommand({
  name: 'secrets.sync',
  kind: 'world',
  summary:
    'Upload keys from .env to the connected Vercel project (all keys, or only the ones listed). Redeploy afterwards.',
  input: z.object({ blockId, keys: z.array(keyName).optional() }),
  describe: (i) =>
    i.keys?.length ? `Sync ${i.keys.join(', ')} to Vercel` : 'Sync all keys to Vercel',
  run: async (i, ctx) => {
    const { folder, projectId } = secretsTargets(ctx, i.blockId)
    if (!folder) throw new Error('Connect a Code block to this Secrets block first')
    if (!projectId) throw new Error('Connect a deployed Vercel block to this Secrets block first')
    const count = await work(i.blockId, 'Saving keys on Vercel…', () =>
      window.oneroof.secrets.sync(folder, projectId, i.keys)
    )
    done(i.blockId, 'Saved on Vercel. Redeploy so your site picks them up.')
    return { output: { synced: count } }
  }
})

export const secretsRemove = defineCommand({
  name: 'secrets.remove',
  kind: 'world',
  summary: 'Remove a key from the .env file, from Vercel, or both.',
  input: z.object({
    blockId,
    key: keyName,
    local: z.boolean().default(true),
    vercel: z.boolean().default(true)
  }),
  describe: (i) =>
    `Remove ${i.key} from ${[i.local && '.env', i.vercel && 'Vercel'].filter(Boolean).join(' and ')}`,
  run: async (i, ctx) => {
    const { folder, projectId } = secretsTargets(ctx, i.blockId)
    if (i.local && !folder) throw new Error('Connect a Code block to remove local keys')
    await work(i.blockId, `Removing ${i.key}…`, () =>
      window.oneroof.secrets.remove(i.local ? (folder ?? null) : null, i.key, {
        local: i.local,
        vercelProjectId: i.vercel ? projectId : undefined
      })
    )
    done(i.blockId, `Removed ${i.key}`)
    return { output: null }
  }
})

export const worldCommands = {
  'github.push': githubPush,
  'vercel.deploy': vercelDeploy,
  'secrets.set': secretsSet,
  'secrets.sync': secretsSync,
  'secrets.remove': secretsRemove
}
