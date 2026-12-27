import type { Edge, Node } from '@xyflow/react'

// Project frames. A project is every block joined (by lines, either way) to a
// Code block. Frames are worked out from the canvas each time it changes, so
// they never go stale and are never saved: the blocks are the truth.

export type Area = {
  id: string
  codeId: string
  title: string
  members: string[]
  x: number
  y: number
  width: number
  height: number
}

const PAD = 36
const HEAD = 56 // room for the frame's top bar

export function projectAreas(nodes: Node[], edges: Edge[]): Area[] {
  const blocks = nodes.filter((n) => n.type !== 'area' && n.type !== 'ghost')
  const byId = new Map(blocks.map((n) => [n.id, n]))

  // Union-find: blocks that share a line end up in the same group
  const parent = new Map(blocks.map((n) => [n.id, n.id]))
  const root = (id: string): string => {
    let r = id
    while (parent.get(r) !== r) r = parent.get(r)!
    parent.set(id, r)
    return r
  }
  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target)) continue
    parent.set(root(e.source), root(e.target))
  }
  const groups = new Map<string, Node[]>()
  for (const n of blocks) {
    const r = root(n.id)
    groups.set(r, [...(groups.get(r) ?? []), n])
  }

  const areas: Area[] = []
  for (const members of groups.values()) {
    const code =
      members.find((n) => n.type === 'code' && (n.data as { folderPath?: string }).folderPath) ??
      members.find((n) => n.type === 'code')
    if (!code) continue // loose blocks with no project get no frame
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const n of members) {
      const w = n.measured?.width ?? 270
      const h = n.measured?.height ?? 220
      minX = Math.min(minX, n.position.x)
      minY = Math.min(minY, n.position.y)
      maxX = Math.max(maxX, n.position.x + w)
      maxY = Math.max(maxY, n.position.y + h)
    }
    const name = (code.data as { projectName?: string }).projectName
    areas.push({
      id: `area:${code.id}`,
      codeId: code.id,
      title: name || 'New project',
      members: members.map((n) => n.id),
      x: minX - PAD,
      y: minY - PAD - HEAD,
      width: Math.max(maxX - minX + PAD * 2, 340),
      height: maxY - minY + PAD * 2 + HEAD
    })
  }
  return areas
}
