import type { Node, XYPosition } from '@xyflow/react'
import * as cmd from '../commands'
import { getCanvas } from '../commands/core'
import { fitAll, focusBlock, pause } from './camera'

type Existing = Awaited<ReturnType<typeof window.oneroof.project.findExisting>>
// The folder scan, plus what already exists online for its repo
export type ProjectScan = Awaited<ReturnType<typeof window.oneroof.project.scan>> & {
  existing?: Existing
}

// Fields the app fills in by itself while running. A block holding nothing
// else is still "untouched" and can be cleared away.
const LIVE = new Set(['isGitRepo', 'folderMissing', 'needsRepick'])
const untouched = (n: Node): boolean =>
  Object.entries(n.data ?? {}).every(([k, v]) => LIVE.has(k) || v === '' || v == null)

export const toRepoName = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 90) || 'my-app'

// What oneroof will put on the canvas for this folder, in plain words
export function describePlan(scan: ProjectScan): string[] {
  const ex = scan.existing
  const lines = [
    scan.remote
      ? `Your code, saved to its GitHub repo ${scan.remote.owner}/${scan.remote.repo}`
      : 'Your code, saved to a private GitHub repo'
  ]
  if (scan.website) {
    lines.push(
      ex?.vercel
        ? `Your ${scan.website.framework}, still at ${ex.vercel.url.replace(/^https:\/\//, '')} (your existing Vercel project)`
        : `Your ${scan.website.framework}${scan.website.rootDir ? ` from ${scan.website.rootDir}/` : ''}, online with Vercel`
    )
  }
  if (scan.backend) {
    const where = scan.backend.rootDir ? ` from ${scan.backend.rootDir}/` : ''
    lines.push(
      ex?.render
        ? `Your ${scan.backend.framework} backend${where}, on your existing Render service ${ex.render.name}`
        : `Your ${scan.backend.framework} backend${where}, running free on Render`
    )
  }
  if (scan.website && scan.backend) lines.push('The website and backend connected to each other')
  if (!scan.website && !scan.backend) {
    lines.push(
      scan.appKind
        ? `Nothing to host: a ${scan.appKind} doesn't run on a web server`
        : 'No website or backend found, so nothing to host yet'
    )
  }
  if ((scan.website || scan.backend) && scan.keyCount > 0) {
    lines.push(
      `${scan.keyCount} private key${scan.keyCount === 1 ? '' : 's'} from your .env, sent where they're needed`
    )
  }
  return lines
}

// Lay out the right blocks for a scanned folder, already filled in and joined.
// One undo step. Returns the new Code block's id.
export async function buildProjectCanvas(folderPath: string, scan: ProjectScan): Promise<string> {
  const ctx = getCanvas()
  const website = !!scan.website
  const backend = !!scan.backend
  // Keys only matter when something runs online to use them
  const keys = scan.keyCount > 0 && (website || backend)
  // Reuse what exists: the folder's own GitHub repo, and the Vercel project and
  // Render service already deploying it, so nothing gets duplicated
  const repo = scan.remote?.repo ?? toRepoName(scan.name)
  const vercelName = scan.existing?.vercel?.name ?? toRepoName(repo)
  const SERVICE = /^[a-z0-9][a-z0-9-]{0,62}$/i
  const existingService = scan.existing?.render?.name
  const serviceName =
    existingService && SERVICE.test(existingService)
      ? existingService
      : `${
          toRepoName(repo)
            .replace(/[^a-z0-9-]+/g, '-')
            .replace(/^-+/, '') || 'app'
        }-api`.slice(0, 60)

  return cmd.grouped(`Set up ${scan.name}`, async () => {
    // Clear blocks nobody has touched (like the starter blocks), keep real work
    for (const n of ctx.getNodes().filter(untouched)) {
      await cmd.run('canvas.removeBlock', { blockId: n.id })
    }
    const rest = ctx.getNodes()
    const origin: XYPosition = rest.length
      ? {
          x: Math.max(...rest.map((n) => n.position.x)) + 560,
          y: Math.min(...rest.map((n) => n.position.y))
        }
      : { x: 80, y: 80 }
    const at = (dx: number, dy: number): XYPosition => ({ x: origin.x + dx, y: origin.y + dy })

    // Top row: code → GitHub → website. Below: backend, keys under GitHub.
    const code = await cmd.run('canvas.addBlock', {
      type: 'code',
      position: at(0, website ? 120 : 40)
    })
    await cmd.run('canvas.setFolder', { blockId: code.blockId, folderPath })
    await show(code.blockId)

    const gh = await cmd.run('canvas.addBlock', {
      type: 'github',
      position: at(380, website ? 80 : 0)
    })
    await cmd.run('canvas.connect', { from: code.blockId, to: gh.blockId })
    await cmd.run('canvas.setField', { blockId: gh.blockId, field: 'repoName', value: repo })
    await cmd.run('canvas.setField', { blockId: gh.blockId, field: 'visibility', value: 'private' })
    await show(gh.blockId)

    let vercelId: string | null = null
    if (website) {
      const v = await cmd.run('canvas.addBlock', { type: 'vercel', position: at(780, 0) })
      vercelId = v.blockId
      await cmd.run('canvas.connect', { from: gh.blockId, to: v.blockId })
      await cmd.run('canvas.setField', {
        blockId: v.blockId,
        field: 'projectName',
        value: vercelName
      })
      if (scan.website?.rootDir) {
        await cmd.run('canvas.setField', {
          blockId: v.blockId,
          field: 'rootDir',
          value: scan.website.rootDir
        })
      }
      await show(v.blockId)
    }

    let renderId: string | null = null
    if (backend && scan.backend) {
      const r = await cmd.run('canvas.addBlock', {
        type: 'render',
        position: website ? at(780, 380) : at(780, 0)
      })
      renderId = r.blockId
      await cmd.run('canvas.connect', { from: gh.blockId, to: r.blockId })
      const b = scan.backend
      const fields: Record<string, string> = {
        serviceName,
        rootDir: b.rootDir,
        runtime: b.runtime,
        buildCommand: b.buildCommand,
        startCommand: b.startCommand
      }
      for (const [field, value] of Object.entries(fields)) {
        await cmd.run('canvas.setField', { blockId: r.blockId, field, value })
      }
      if (vercelId) await cmd.run('canvas.connect', { from: r.blockId, to: vercelId })
      await show(r.blockId)
    }

    if (keys) {
      const s = await cmd.run('canvas.addBlock', {
        type: 'secrets',
        position: at(380, website ? 460 : 380)
      })
      await cmd.run('canvas.connect', { from: code.blockId, to: s.blockId })
      if (vercelId) await cmd.run('canvas.connect', { from: s.blockId, to: vercelId })
      if (renderId) await cmd.run('canvas.connect', { from: s.blockId, to: renderId })
      await show(s.blockId)
    }
    // Step back to show the whole thing
    await pause(250)
    fitAll()
    return code.blockId
  })
}

// Glide to the block that was just made and give people a moment to see it
async function show(blockId: string): Promise<void> {
  focusBlock(blockId, { zoom: 0.95, duration: 420 })
  await pause(620)
}
