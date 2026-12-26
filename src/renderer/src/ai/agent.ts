import type { Edge, Node, XYPosition } from '@xyflow/react'
import * as cmd from '../commands'
import type { CommandDef } from '../commands/core'
import { useRuns } from '../stores/runs'
import { addItem, getPlan, updatePlan, useAi, type Mode, type Step } from '../stores/ai'

// The loop: you type → the AI writes a plan (tool calls) → oneroof shows it as
// ghosts → depending on the mode, it runs right away or waits for you.

// Steps that ask even in Full auto: they're hard or impossible to take back
function alwaysAsk(step: Step): boolean {
  if (step.name === 'secrets.remove') return step.input.vercel !== false
  if (step.name === 'canvas.setField') {
    return step.input.field === 'visibility' && step.input.value === 'public'
  }
  return false
}

export function needsApproval(step: Step, mode: Mode): boolean {
  if (mode === 'ask' || mode === 'plan') return true
  if (mode === 'auto-canvas') return step.kind === 'world' || alwaysAsk(step)
  return alwaysAsk(step)
}

// ───────────── What the AI sees ─────────────

const basename = (p?: string): string | null => (p ? (p.split(/[\\/]/).pop() ?? p) : null)

function describeCanvas(nodes: Node[], edges: Edge[]): string {
  const runs = useRuns.getState().runs
  const blocks = nodes.map((n) => {
    const d = n.data as Record<string, unknown>
    const base = {
      id: n.id,
      type: n.type,
      at: { x: Math.round(n.position.x), y: Math.round(n.position.y) }
    }
    const run = runs[n.id]
    const status =
      run?.status === 'running'
        ? `busy: ${run.message}`
        : run?.status === 'error'
          ? `last action failed: ${run.message}`
          : undefined
    switch (n.type) {
      case 'code':
        return { ...base, folder: basename(d.folderPath as string), status }
      case 'github':
        return {
          ...base,
          repoName: d.repoName ?? null,
          pushedTo: d.repoFullName ?? null,
          visibility: d.visibility ?? 'private',
          status
        }
      case 'vercel':
        return {
          ...base,
          projectName: d.projectName ?? null,
          deployed: !!d.projectId,
          url: d.url ?? null,
          status
        }
      default:
        return { ...base, status }
    }
  })
  const lines = edges.map((e) => `${e.source} -> ${e.target}`)
  return JSON.stringify({ blocks, lines })
}

function systemPrompt(nodes: Node[], edges: Edge[]): string {
  return `You are the assistant inside oneroof, a desktop app where blocks on a canvas do real work.
Blocks: code (a project folder on this computer), github (pushes that folder to a repo), vercel (deploys the repo), secrets (.env keys, synced to Vercel).
Allowed lines: code -> github, code -> secrets, github -> vercel, secrets -> vercel.

You act ONLY by calling the tools. Calling a tool does not run it: you are writing a plan that the user will see on the canvas and approve. Call ALL the tools for the plan in one reply.

Rules:
- Make the smallest plan that does what the user asked. Reuse blocks and lines that already exist; don't redo finished work.
- When you add a block, give it an id like "github-2" that is not on the canvas yet, and use that id in later steps.
- A new code block has no folder. Only the user can choose it, so say so in your reply.
- github.push needs a repoName on the github block (set it with canvas.setField). vercel.deploy needs a projectName on the vercel block and a github block that has been pushed (or is pushed earlier in your plan).
- Never invent secret values. Use secrets.set only with a value the user typed in this chat.
- Signing in to GitHub or Vercel happens inside the blocks; you can't do it for the user.
- If the request is unclear or not possible with these tools, call no tools: ask one short question or explain.
- Finish with one or two plain sentences saying what the plan does. No markdown headings.

Current canvas:
${describeCanvas(nodes, edges)}`
}

function history(): Array<{ role: 'user' | 'assistant'; content: string }> {
  return useAi
    .getState()
    .items.slice(-8)
    .map((it) => {
      if (!it.plan) return { role: it.role, content: it.text }
      const mark = { done: '✓', error: '✗', skipped: '–', pending: '…', running: '…' }
      const lines = it.plan.steps.map(
        (s) => `${mark[s.status]} ${s.label}${s.error ? ` (${s.error})` : ''}`
      )
      return {
        role: it.role,
        content: `${it.text}\n[Plan ${it.plan.state}]\n${lines.join('\n')}`
      }
    })
}

// ───────────── Turning tool calls into a checked plan ─────────────

// Give new blocks a sensible spot: next to the block that feeds them
function layout(
  steps: Array<{ name: string; input: Record<string, unknown> }>,
  nodes: Node[]
): void {
  const pos = new Map<string, XYPosition>(nodes.map((n) => [n.id, n.position]))
  let right = nodes.length ? Math.max(...nodes.map((n) => n.position.x)) : -300
  const children = new Map<string, number>()
  for (const s of steps) {
    if (s.name !== 'canvas.addBlock') continue
    const id = String(s.input.id)
    if (s.input.position) {
      pos.set(id, s.input.position as XYPosition)
      continue
    }
    const feeder = steps.find(
      (t) => t.name === 'canvas.connect' && t.input.to === id && pos.has(String(t.input.from))
    )
    let at: XYPosition
    if (feeder) {
      const from = String(feeder.input.from)
      const base = pos.get(from)!
      const k = children.get(from) ?? 0
      children.set(from, k + 1)
      at = { x: base.x + 380, y: base.y + k * 300 }
    } else {
      at = { x: right + 380, y: 200 }
    }
    s.input.position = at
    pos.set(id, at)
    right = Math.max(right, at.x)
  }
}

function toSteps(raw: Array<{ name: string; input: Record<string, unknown> }>): Step[] {
  return raw.map((r) => {
    const def = (cmd.commands as Record<string, CommandDef | undefined>)[r.name]
    if (!def) {
      return {
        ...r,
        kind: 'canvas',
        label: r.name,
        status: 'error',
        error: 'oneroof has no such action'
      }
    }
    const parsed = def.input.safeParse(r.input)
    if (!parsed.success) {
      return {
        ...r,
        kind: def.kind,
        label: r.name,
        status: 'error',
        error: parsed.error.issues.map((i) => i.message).join('; ')
      }
    }
    const extra = r.name === 'canvas.addBlock' ? ` (${String(r.input.id)})` : ''
    return {
      ...r,
      kind: def.kind,
      label: def.describe(parsed.data) + extra,
      status: 'pending'
    }
  })
}

// ───────────── Talking ─────────────

export async function send(text: string, nodes: Node[], edges: Edge[]): Promise<void> {
  const message = text.trim()
  if (!message || useAi.getState().thinking) return
  const past = history()
  addItem({ role: 'user', text: message })
  useAi.setState({ thinking: true })
  try {
    const result = await window.oneroof.ai.plan({
      system: systemPrompt(nodes, edges),
      messages: [...past, { role: 'user', content: message }],
      tools: cmd.describeCommands(),
      takenIds: nodes.map((n) => n.id)
    })
    layout(result.steps, nodes)
    const steps = toSteps(result.steps)
    const reply = result.text || (steps.length ? 'Here is the plan.' : "I couldn't make a plan.")
    if (steps.length === 0) {
      addItem({ role: 'assistant', text: reply })
      return
    }
    const id = addItem({
      role: 'assistant',
      text: reply,
      plan: { steps, state: 'proposed', approved: false }
    })
    void advance(id)
  } catch (err) {
    addItem({ role: 'assistant', text: cmd.cleanError(err), error: true })
  } finally {
    useAi.setState({ thinking: false })
  }
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// Run steps in order until one needs approval (then wait), fails, or all are done
export async function advance(itemId: string): Promise<void> {
  const start = getPlan(itemId)
  if (!start || ['running', 'done', 'failed', 'rejected'].includes(start.state)) return
  if (start.steps.some((s) => s.status === 'error')) {
    updatePlan(itemId, (p) => ({ ...p, state: 'failed' }))
    return
  }
  const mode = useAi.getState().mode
  if (mode === 'plan' && !start.approved) return // plan only: just show it

  updatePlan(itemId, (p) => ({ ...p, state: 'running' }))
  const setStep = (i: number, change: Partial<Step>): void =>
    updatePlan(itemId, (p) => ({
      ...p,
      steps: p.steps.map((s, j) => (j === i ? { ...s, ...change } : s))
    }))

  // All of the plan's canvas changes become ONE undo step
  await cmd.grouped('AI plan', async () => {
    for (let i = 0; ; i++) {
      const plan = getPlan(itemId)
      if (!plan || i >= plan.steps.length) break
      const step = plan.steps[i]
      if (step.status !== 'pending') continue
      if (!plan.approved && needsApproval(step, useAi.getState().mode)) {
        updatePlan(itemId, (p) => ({ ...p, state: 'waiting' }))
        return
      }
      setStep(i, { status: 'running' })
      try {
        await cmd.run(step.name as cmd.CommandName, step.input as never)
        setStep(i, { status: 'done' })
      } catch (err) {
        setStep(i, { status: 'error', error: cmd.cleanError(err) })
        updatePlan(itemId, (p) => ({
          ...p,
          state: 'failed',
          steps: p.steps.map((s) => (s.status === 'pending' ? { ...s, status: 'skipped' } : s))
        }))
        return
      }
      if (step.kind === 'canvas') await pause(300) // let you watch the blocks appear
    }
    updatePlan(itemId, (p) => ({ ...p, state: 'done' }))
  })
}

export function approve(itemId: string): void {
  updatePlan(itemId, (p) => ({ ...p, approved: true, state: 'waiting' }))
  void advance(itemId)
}

export function reject(itemId: string): void {
  updatePlan(itemId, (p) => ({
    ...p,
    state: 'rejected',
    steps: p.steps.map((s) => (s.status === 'pending' ? { ...s, status: 'skipped' } : s))
  }))
}

// ───────────── Ghosts: the plan, drawn on the canvas before it runs ─────────────

export function ghostsFor(
  items: ReturnType<typeof useAi.getState>['items'],
  nodes: Node[]
): { nodes: Node[]; edges: Edge[] } {
  const ghostNodes: Node[] = []
  const ghostEdges: Edge[] = []
  const live = new Set(nodes.map((n) => n.id))
  let order = 0
  for (const it of items) {
    const plan = it.plan
    if (!plan || !['proposed', 'waiting', 'running'].includes(plan.state)) continue
    const fields = new Map<string, string>()
    for (const s of plan.steps) {
      if (s.name === 'canvas.setField' && typeof s.input.value === 'string') {
        fields.set(String(s.input.blockId), s.input.value)
      }
    }
    for (const s of plan.steps) {
      if (s.status !== 'pending' && s.status !== 'running') continue
      if (s.name === 'canvas.addBlock') {
        const id = String(s.input.id)
        if (live.has(id)) continue
        ghostNodes.push({
          id,
          type: 'ghost',
          position: s.input.position as XYPosition,
          data: { blockType: s.input.type, title: fields.get(id), order: order++ },
          draggable: false,
          selectable: false,
          connectable: false
        })
      }
    }
    const ends = new Set([...live, ...ghostNodes.map((n) => n.id)])
    for (const s of plan.steps) {
      if (s.status !== 'pending' && s.status !== 'running') continue
      if (s.name !== 'canvas.connect') continue
      const from = String(s.input.from)
      const to = String(s.input.to)
      if (!ends.has(from) || !ends.has(to)) continue
      ghostEdges.push({
        id: `ghost-${from}-${to}`,
        source: from,
        target: to,
        className: 'edge--ghost',
        animated: true,
        selectable: false,
        focusable: false
      })
    }
  }
  return { nodes: ghostNodes, edges: ghostEdges }
}
