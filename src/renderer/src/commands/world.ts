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
  input: z.object({
    blockId,
    message: z.string().max(500).optional(),
    noteByOneroof: z.boolean().optional()
  }),
  describe: (i) => `Push to GitHub (${i.blockId})`,
  run: async (i, ctx) => {
    const gh = block(ctx, i.blockId, 'github')
    const data = gh.data as {
      repoName?: string
      description?: string
      visibility?: string
      commitMessage?: string
      noteByOneroof?: boolean
    }
    const message = (i.message ?? data.commitMessage ?? '').trim() || undefined
    // Notes oneroof wrote (its own steps, or "Write it for me") credit oneroof
    const noteByOneroof = i.message ? i.noteByOneroof === true : data.noteByOneroof === true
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
        message,
        noteByOneroof
      })
    )
    // The message was for this push only: clear the box
    patchData(ctx, gh.id, {
      repoUrl: result.repoUrl,
      repoFullName: result.fullName,
      commitMessage: '',
      noteByOneroof: false
    })
    patchData(ctx, code.node.id, { isGitRepo: true })
    setLine(ctx, code.edgeId, 'edge--live')
    const n = result.filesChanged
    done(
      gh.id,
      n > 0
        ? `Pushed ${n} file${n === 1 ? '' : 's'}${result.message ? `: "${result.message.split('\n')[0]}"` : ''}${result.messageNote ? `. ${result.messageNote}.` : ''}`
        : 'Already up to date'
    )

    // Make sure Vercel actually deploys THIS commit
    for (const r of downstream(ctx, gh.id, 'render')) watchClosely(r.id, 3 * 60 * 1000)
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
    const data = v.data as { projectName?: string; rootDir?: string }
    const gh = upstream(ctx, v.id, 'github')
    const repoFullName = (gh?.node.data as { repoFullName?: string } | undefined)?.repoFullName
    if (!gh) throw new Error('Connect a GitHub block to this Vercel block first')
    if (!repoFullName) throw new Error('Push to GitHub first')
    if (!data.projectName) throw new Error('Give the Vercel block a project name first')

    const commit = i.branch && i.commitSha ? { branch: i.branch, commitSha: i.commitSha } : {}
    // The folder lets the deploy doctor look at the project's files if it fails
    const code = upstream(ctx, gh.node.id, 'code')
    const folder = (code?.node.data as { folderPath?: string } | undefined)?.folderPath
    const result = await work(v.id, 'Starting…', () =>
      window.oneroof.vercel.deploy({
        nodeId: v.id,
        projectName: data.projectName!,
        repoFullName,
        folder,
        rootDirectory: data.rootDir || undefined,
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

// Tell the website where the backend is: an API URL env var (frameworks with a
// build step) or an /api proxy in vercel.json (any site, even plain HTML)
export const vercelConnectBackend = defineCommand({
  name: 'vercel.connectBackend',
  kind: 'world',
  summary:
    'Connect the website (vercel block) to the backend (a render block with a line to it). mode: "auto" (default; picks env var for Vite/Next/etc, proxy for plain sites), "env" (sets e.g. VITE_API_URL and redeploys) or "proxy" (forwards /api/* to the backend via vercel.json and pushes).',
  input: z.object({ blockId, mode: z.enum(['auto', 'env', 'proxy']).optional() }),
  describe: (i) => `Connect the backend to the website (${i.blockId})`,
  run: async (i, ctx) => {
    const v = block(ctx, i.blockId, 'vercel')
    const vd = v.data as { projectId?: string; backendChoice?: 'auto' | 'env' | 'proxy' }
    const back = upstream(ctx, v.id, 'render')
    const url = (back?.node.data as { url?: string | null } | undefined)?.url
    const gh = upstream(ctx, v.id, 'github')
    const code = gh ? upstream(ctx, gh.node.id, 'code') : null
    const folder = (code?.node.data as { folderPath?: string } | undefined)?.folderPath
    if (!back) throw new Error('Draw a line from a Render block to this Vercel block first')
    if (!url) throw new Error('Set up the Render backend first')
    if (!gh || !folder) throw new Error('This Vercel block needs a GitHub block with a Code folder')
    const choice = i.mode ?? vd.backendChoice ?? 'auto'

    const wired = await work(v.id, 'Connecting the backend…', async () => {
      const fe = await window.oneroof.wiring.detect(folder)
      const mode = choice === 'auto' ? fe.mode : choice
      // Env vars only reach sites that are built (Vite, Next…). Plain HTML never sees them.
      if (mode === 'env' && !fe.envKey) {
        throw new Error(
          `This looks like a ${fe.framework} with no build step, so an env var can't reach it. Use /api proxy (or Auto).`
        )
      }
      if (mode === 'env') {
        const key = fe.envKey ?? 'VITE_API_URL'
        if (!vd.projectId) throw new Error('Deploy the website once first')
        await window.oneroof.wiring.setVercelEnv(vd.projectId, key, url)
        return { mode, key, changed: true }
      }
      const { changed } = await window.oneroof.wiring.writeProxy(folder, url)
      return { mode, key: null, changed }
    })
    patchData(ctx, v.id, {
      wiredMode: wired.mode,
      wiredChoice: choice,
      wiredUrl: url,
      wiredKey: wired.key
    })
    setLine(ctx, back.edgeId, 'edge--live')
    setRun(v.id, undefined) // free the block so the follow-up steps can use it

    // Apply it: env vars need a redeploy; a new vercel.json needs a push
    // (and Vercel deploys every push)
    if (wired.mode === 'env') await run('vercel.deploy', { blockId: v.id })
    else if (wired.changed) {
      await run('github.push', {
        blockId: gh.node.id,
        message: 'Forward /api to the backend',
        noteByOneroof: true
      })
    }
    done(
      v.id,
      wired.mode === 'env'
        ? `Backend connected: ${wired.key} points to your backend`
        : 'Backend connected: /api/* on your site goes to your backend'
    )
    return { output: { mode: wired.mode } }
  }
})

// ───────────── Secrets ─────────────
// The AI can name keys and trigger syncs. Values stay in the main process.

type Target = 'vercel' | 'render'
const targetName = (t: Target): string => (t === 'render' ? 'Render' : 'Vercel')

// Where keys go: the connected Vercel or Render block (Vercel first if both)
function secretsTargets(
  ctx: CanvasCtx,
  id: string,
  want?: Target
): { folder?: string; projectId?: string; target: Target; targetId?: string } {
  block(ctx, id, 'secrets')
  const code = upstream(ctx, id, 'code')
  const vercel = downstream(ctx, id, 'vercel')[0]
  const render = downstream(ctx, id, 'render')[0]
  const target: Target = want ?? (vercel ? 'vercel' : render ? 'render' : 'vercel')
  const node = target === 'render' ? render : vercel
  const data = node?.data as { projectId?: string; serviceId?: string } | undefined
  return {
    folder: (code?.node.data as { folderPath?: string } | undefined)?.folderPath,
    projectId: target === 'render' ? data?.serviceId : data?.projectId,
    target,
    targetId: node?.id
  }
}

const target = z.enum(['vercel', 'render']).optional()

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
    'Upload keys from .env to the connected Vercel or Render block (target; Vercel by default). All keys, or only the ones listed. Redeploy afterwards.',
  input: z.object({ blockId, keys: z.array(keyName).optional(), target }),
  describe: (i) =>
    `Sync ${i.keys?.length ? i.keys.join(', ') : 'all keys'} to ${targetName(i.target ?? 'vercel')}`,
  run: async (i, ctx) => {
    const t = secretsTargets(ctx, i.blockId, i.target)
    const name = targetName(t.target)
    if (!t.folder) throw new Error('Connect a Code block to this Secrets block first')
    if (!t.projectId) throw new Error(`Connect a set-up ${name} block to this Secrets block first`)
    const folder = t.folder
    const projectId = t.projectId
    const count = await work(i.blockId, `Saving keys on ${name}…`, () =>
      window.oneroof.secrets.sync(folder, projectId, i.keys)
    )
    done(i.blockId, `Saved on ${name}. Redeploy so your app picks them up.`)
    return { output: { synced: count } }
  }
})

export const secretsRemove = defineCommand({
  name: 'secrets.remove',
  kind: 'world',
  summary:
    'Remove a key from the .env file (local), from the connected Vercel or Render block (vercel: true means the remote target), or both.',
  input: z.object({
    blockId,
    key: keyName,
    local: z.boolean().default(true),
    vercel: z.boolean().default(true),
    target
  }),
  describe: (i) =>
    `Remove ${i.key} from ${[i.local && '.env', i.vercel && targetName(i.target ?? 'vercel')].filter(Boolean).join(' and ')}`,
  run: async (i, ctx) => {
    const { folder, projectId } = secretsTargets(ctx, i.blockId, i.target)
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

// ───────────── Render ─────────────

type RenderData = {
  serviceName?: string
  rootDir?: string
  runtime?: 'node' | 'python'
  buildCommand?: string
  startCommand?: string
  serviceId?: string
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// Blocks whose "waiting for you in the browser" step was cancelled
const cancelled = new Set<string>()
export function cancelWaiting(blockId: string): void {
  cancelled.add(blockId)
}

// Free backends can't be created through Render's API, so: write render.yaml
// (plan: free), push it, let the user approve it once in Render's window,
// then find the new service and take over.
export const renderCreate = defineCommand({
  name: 'render.create',
  kind: 'world',
  summary:
    'Create a free backend on Render from the connected GitHub repo. The block needs serviceName, runtime, buildCommand and startCommand. The user approves it once in a Render window.',
  input: z.object({ blockId }),
  describe: (i) => `Create the backend on Render (${i.blockId})`,
  run: async (i, ctx) => {
    const r = block(ctx, i.blockId, 'render')
    const d = r.data as RenderData
    const gh = upstream(ctx, r.id, 'github')
    const repoFullName = (gh?.node.data as { repoFullName?: string } | undefined)?.repoFullName
    const code = gh ? upstream(ctx, gh.node.id, 'code') : null
    const folderPath = (code?.node.data as { folderPath?: string } | undefined)?.folderPath
    if (!gh) throw new Error('Connect a GitHub block to this Render block first')
    if (!repoFullName) throw new Error('Push to GitHub first')
    if (!folderPath) throw new Error("The GitHub block's Code block needs a folder")
    if (!d.serviceName || !d.runtime || !d.buildCommand || !d.startCommand) {
      throw new Error('Fill in the service name, runtime, build and start commands')
    }
    if (d.serviceId) throw new Error('This block already has a Render service')

    const found = await work(r.id, 'Looking for your backend on Render…', async () => {
      // Already there (made earlier, or by hand)? Link it; write nothing.
      const already = await window.oneroof.render.findService(d.serviceName!).catch(() => null)
      if (already) return already
      setRun(r.id, { status: 'running', message: 'Writing render.yaml…', logs: [] })
      await window.oneroof.render.writeBlueprint({
        folderPath,
        name: d.serviceName!,
        rootDir: (d.rootDir ?? '').replace(/^[\\/]+|[\\/]+$/g, ''),
        runtime: d.runtime!,
        buildCommand: d.buildCommand!,
        startCommand: d.startCommand!
      })
      setRun(r.id, { status: 'running', message: 'Pushing render.yaml to GitHub…', logs: [] })
      await run('github.push', {
        blockId: gh.node.id,
        message: 'Add render.yaml for Render',
        noteByOneroof: true
      })
      // Already created (e.g. approved earlier)? Then just link it.
      const existing = await window.oneroof.render.findService(d.serviceName!)
      if (existing) return existing

      await window.oneroof.render.openBlueprint(`https://github.com/${repoFullName}`)
      setRun(r.id, {
        status: 'running',
        message: 'Approve the backend on Render in your browser. oneroof will notice by itself.',
        logs: []
      })
      // Check every 4 seconds for up to 10 minutes
      cancelled.delete(r.id)
      for (let tries = 0; tries < 150; tries++) {
        await sleep(4000)
        if (cancelled.delete(r.id)) throw new Error('Stopped waiting for Render')
        const service = await window.oneroof.render.findService(d.serviceName!).catch(() => null)
        if (service) return service
      }
      throw new Error(
        "Render didn't create the backend within 10 minutes. Click Create to try again."
      )
    })
    patchData(ctx, r.id, {
      serviceId: found.id,
      url: found.url,
      dashboardUrl: found.dashboardUrl
    })
    setLine(ctx, gh.edgeId, 'edge--live')
    done(r.id, 'Backend created. Render is building it now.')
    watchClosely(r.id, 5 * 60 * 1000)
    return { output: { serviceId: found.id, url: found.url } }
  }
})

export const renderDeploy = defineCommand({
  name: 'render.deploy',
  kind: 'world',
  summary: 'Deploy the Render backend again (for example after its keys changed).',
  input: z.object({ blockId }),
  describe: (i) => `Deploy the backend on Render (${i.blockId})`,
  run: async (i, ctx) => {
    const r = block(ctx, i.blockId, 'render')
    const serviceId = (r.data as RenderData).serviceId
    if (!serviceId) throw new Error('Set up the Render backend first')
    await work(r.id, 'Starting a deploy…', () => window.oneroof.render.deploy(serviceId))
    done(r.id, 'Deploy started')
    watchClosely(r.id, 5 * 60 * 1000)
    return { output: null }
  }
})

export const worldCommands = {
  'vercel.connectBackend': vercelConnectBackend,
  'render.create': renderCreate,
  'render.deploy': renderDeploy,
  'github.push': githubPush,
  'vercel.deploy': vercelDeploy,
  'secrets.set': secretsSet,
  'secrets.sync': secretsSync,
  'secrets.remove': secretsRemove
}
