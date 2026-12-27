import type { Edge, Node } from '@xyflow/react'
import * as cmd from '../commands'
import { getCanvas } from '../commands/core'

// "Put it online" as a checklist. Each step reads the canvas fresh when its
// turn comes, so work done by an earlier step (a new repo, a new service) is
// seen, and anything already done is skipped instead of done twice.

export type Step = {
  key: string
  label: string
  blockId: string
  // Why this step isn't needed right now, or null if it should run
  skipReason: () => Promise<string | null>
  go: (message?: string) => Promise<void>
}

type Chain = {
  code: Node
  github: Node
  vercel: Node | null
  render: Node | null
  secrets: Node | null
}

const d = <T>(n: Node | null): T => (n?.data ?? {}) as T
const after = (edges: Edge[], from: string, nodes: Node[], type: string): Node | null => {
  for (const e of edges) {
    if (e.source !== from) continue
    const n = nodes.find((x) => x.id === e.target)
    if (n?.type === type) return n
  }
  return null
}
const linked = (edges: Edge[], from: string | undefined, to: string | undefined): boolean =>
  !!from && !!to && edges.some((e) => e.source === from && e.target === to)

// The project chain this checklist works on: a Code block with a folder and a
// GitHub block after it. Prefers the one given, else the first on the canvas.
export function findChain(codeId?: string, graph?: { nodes: Node[]; edges: Edge[] }): Chain | null {
  const nodes = graph?.nodes ?? getCanvas().getNodes()
  const edges = graph?.edges ?? getCanvas().getEdges()
  const codes = nodes.filter(
    (n) =>
      n.type === 'code' && d<{ folderPath?: string }>(n).folderPath && (!codeId || n.id === codeId)
  )
  for (const code of codes) {
    const github = after(edges, code.id, nodes, 'github')
    if (!github) continue
    return {
      code,
      github,
      vercel: after(edges, github.id, nodes, 'vercel'),
      render: after(edges, github.id, nodes, 'render'),
      secrets: after(edges, code.id, nodes, 'secrets')
    }
  }
  return null
}

// Fresh copy of a block's data right now
const now = <T>(id: string): T =>
  (getCanvas()
    .getNodes()
    .find((n) => n.id === id)?.data ?? {}) as T

async function keysToSend(chain: Chain, target: 'vercel' | 'render'): Promise<number | null> {
  const folder = d<{ folderPath?: string }>(chain.code).folderPath
  const node = target === 'vercel' ? chain.vercel : chain.render
  if (!folder || !node) return null
  const id =
    target === 'vercel'
      ? now<{ projectId?: string }>(node.id).projectId
      : now<{ serviceId?: string }>(node.id).serviceId
  if (!id) return null
  const report = await window.oneroof.secrets.scan(folder, id)
  return report.keys.filter((k) => k.status === 'missing' || k.status === 'changed').length
}

export function planSteps(codeId?: string, graph?: { nodes: Node[]; edges: Edge[] }): Step[] {
  const chain = findChain(codeId, graph)
  if (!chain) return []
  const edges = graph?.edges ?? getCanvas().getEdges()
  const steps: Step[] = []
  const gh = chain.github.id

  steps.push({
    key: 'push',
    label: 'Save your code to GitHub',
    blockId: gh,
    skipReason: async () => null,
    go: async (message) => {
      await cmd.run('github.push', { blockId: gh, ...(message ? { message } : {}) })
    }
  })

  const render = chain.render
  if (render) {
    steps.push({
      key: 'backend',
      label: 'Start your backend on Render',
      blockId: render.id,
      skipReason: async () =>
        now<{ serviceId?: string }>(render.id).serviceId
          ? 'Render rebuilds your backend after every save'
          : null,
      go: async () => {
        await cmd.run('render.create', { blockId: render.id })
      }
    })
    if (chain.secrets && linked(edges, chain.secrets.id, render.id)) {
      const s = chain.secrets.id
      steps.push({
        key: 'keys-backend',
        label: 'Give your backend its keys',
        blockId: s,
        skipReason: async () => {
          const n = await keysToSend(chain, 'render')
          return n === 0 ? 'Keys are already up to date' : null
        },
        go: async () => {
          await cmd.run('secrets.sync', { blockId: s, target: 'render' })
          await cmd.run('render.deploy', { blockId: render.id })
        }
      })
    }
  }

  const vercel = chain.vercel
  if (vercel) {
    steps.push({
      key: 'website',
      label: 'Put your website online',
      blockId: vercel.id,
      skipReason: async () => {
        const projectId = now<{ projectId?: string }>(vercel.id).projectId
        if (!projectId) return null
        // Pointing at a duplicate? The repo's original project is the real
        // one: deploy, which moves this block back to it (same address)
        const repoName = now<{ repoFullName?: string }>(gh).repoFullName
        const original = repoName ? await window.oneroof.vercel.findForRepo(repoName) : null
        if (original && original.id !== projectId) return null
        // After a rollback Vercel stops making new versions live by itself:
        // deploy, which makes the newest one live again
        if (await window.oneroof.vercel.isBehind(projectId)) return null
        return 'Vercel updates your website after every save'
      },
      go: async () => {
        await cmd.run('vercel.deploy', { blockId: vercel.id })
      }
    })
    if (chain.secrets && linked(edges, chain.secrets.id, vercel.id)) {
      const s = chain.secrets.id
      steps.push({
        key: 'keys-website',
        label: 'Give your website its keys',
        blockId: s,
        skipReason: async () => {
          const n = await keysToSend(chain, 'vercel')
          return n === 0 ? 'Keys are already up to date' : null
        },
        go: async () => {
          await cmd.run('secrets.sync', { blockId: s, target: 'vercel' })
          await cmd.run('vercel.deploy', { blockId: vercel.id })
        }
      })
    }
    if (render && linked(edges, render.id, vercel.id)) {
      steps.push({
        key: 'wire',
        label: 'Connect your website to your backend',
        blockId: vercel.id,
        skipReason: async () =>
          now<{ wiredChoice?: string }>(vercel.id).wiredChoice ? 'Already connected' : null,
        go: async () => {
          await cmd.run('vercel.connectBackend', { blockId: vercel.id })
        }
      })
    }
  }
  return steps
}

// Where the finished project lives, for the "you're online" card
export function liveLinks(codeId?: string): { website?: string; backend?: string; repo?: string } {
  const chain = findChain(codeId)
  if (!chain) return {}
  const site = chain.vercel ? now<{ url?: string }>(chain.vercel.id).url : undefined
  const api = chain.render ? now<{ url?: string | null }>(chain.render.id).url : undefined
  const repo = now<{ repoUrl?: string }>(chain.github.id).repoUrl
  return {
    website: site ? (site.startsWith('http') ? site : `https://${site}`) : undefined,
    backend: api ?? undefined,
    repo
  }
}

// Has this project been put online before? (Changes the button's words.)
export function isOnline(codeId?: string, graph?: { nodes: Node[]; edges: Edge[] }): boolean {
  const chain = findChain(codeId, graph)
  if (!chain) return false
  return !!(
    (chain.vercel && d<{ projectId?: string }>(chain.vercel).projectId) ||
    (chain.render && d<{ serviceId?: string }>(chain.render).serviceId)
  )
}
