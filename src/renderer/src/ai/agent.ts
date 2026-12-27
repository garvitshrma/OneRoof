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
      case 'render':
        return {
          ...base,
          serviceName: d.serviceName ?? null,
          runtime: d.runtime ?? null,
          created: !!d.serviceId,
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
Blocks: code (a project folder on this computer), github (pushes that folder to a repo), vercel (deploys the repo as a website), render (runs a backend from the repo, free plan), secrets (.env keys, synced to Vercel or Render).
Allowed lines: code -> github, code -> secrets, github -> vercel, github -> render, secrets -> vercel, secrets -> render, render -> vercel (the website uses the backend).
The standard wiring for a project is all four: code -> github -> vercel, and code -> secrets -> vercel.

You act ONLY by calling the tools. Calling a tool does not run it: you are writing a plan that the user will see on the canvas and approve. Call ALL the tools for the plan in one reply.

Rules:
- Make the smallest plan that does what the user asked. Reuse blocks and lines that already exist; don't redo finished work.
- When you add a block, give it an id like "github-2" that is not on the canvas yet, and use that id in later steps.
- A new code block has no folder. Only the user can choose it, so say so in your reply.
- If the user wants something online, on GitHub or deployed, the plan must END with the github.push and/or vercel.deploy steps. Creating blocks is not enough.
- To connect a website to its backend: canvas.connect render -> vercel, then vercel.connectBackend.
- A new render block needs render.create (after github.push). The user approves it once in a Render window. A render block that already has a service uses render.deploy.
- github.push needs a repoName on the github block (set it with canvas.setField). vercel.deploy needs a projectName on the vercel block and a github block that has been pushed (or is pushed earlier in your plan).
- Never invent secret values. Use secrets.set only with a value the user typed in this chat.
- Signing in to GitHub or Vercel happens inside the blocks; you can't do it for the user.
- If the request is unclear or not possible with these tools, call no tools: ask one short question or explain.
- Use the exact block ids from the canvas below. Lines are directional: always from the left block to the right one (code -> github, never github -> code).
- Finish with one or two plain sentences saying what the plan does. No markdown headings.

Example. Canvas has code-1 (with a folder) and nothing else. User: "put this on github and deploy it".
Tool calls, in one reply:
canvas.addBlock {type:"github", id:"github-1"}; canvas.connect {from:"code-1", to:"github-1"};
canvas.setField {blockId:"github-1", field:"repoName", value:"<folder name>"}; github.push {blockId:"github-1"};
canvas.addBlock {type:"vercel", id:"vercel-1"}; canvas.connect {from:"github-1", to:"vercel-1"};
canvas.setField {blockId:"vercel-1", field:"projectName", value:"<folder name, lowercase>"}; vercel.deploy {blockId:"vercel-1"}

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

// ───────────── Dry run: try the plan on an invisible copy of the canvas ─────────────

type Ctx = Parameters<CommandDef['run']>[1]

// Catches impossible steps BEFORE you see the plan: missing blocks, wrong
// lines, a push with no folder... Steps that are already done get dropped.
export async function dryRun(steps: Step[], nodes: Node[], edges: Edge[]): Promise<Step[]> {
  let ns = nodes.map((n) => ({ ...n, data: { ...n.data } }))
  let es = [...edges]
  const ctx: Ctx = {
    getNodes: () => ns,
    getEdges: () => es,
    setNodes: (u) => void (ns = u(ns)),
    setEdges: (u) => void (es = u(es))
  }
  const pushed = new Set(
    ns
      .filter((n) => n.type === 'github' && (n.data as { repoFullName?: string }).repoFullName)
      .map((n) => n.id)
  )
  const block = (id: unknown): Node | undefined => ns.find((n) => n.id === id)
  const feeder = (id: string, type: string): Node | undefined => {
    const e = es.find((x) => x.target === id && block(x.source)?.type === type)
    return e ? block(e.source) : undefined
  }
  const worldCheck = (s: Step): string | null => {
    const b = block(s.input.blockId)
    if (!b) return `There is no block "${String(s.input.blockId)}"`
    const d = b.data as Record<string, unknown>
    switch (s.name) {
      case 'github.push': {
        if (b.type !== 'github') return `${b.id} is not a GitHub block`
        const code = feeder(b.id, 'code')
        if (!code) return `${b.id} needs a Code block connected to it`
        if (!(code.data as { folderPath?: string }).folderPath)
          return `${code.id} has no folder yet. The user must choose one first.`
        if (!d.repoName) return `${b.id} needs a repoName (use canvas.setField first)`
        pushed.add(b.id)
        return null
      }
      case 'vercel.deploy': {
        if (b.type !== 'vercel') return `${b.id} is not a Vercel block`
        const gh = feeder(b.id, 'github')
        if (!gh) return `${b.id} needs a GitHub block connected to it`
        if (!pushed.has(gh.id)) return `${gh.id} must be pushed before deploying`
        if (!d.projectName) return `${b.id} needs a projectName (use canvas.setField first)`
        return null
      }
      case 'render.create': {
        if (b.type !== 'render') return `${b.id} is not a Render block`
        const gh = feeder(b.id, 'github')
        if (!gh) return `${b.id} needs a GitHub block connected to it`
        if (!pushed.has(gh.id)) return `${gh.id} must be pushed before creating the backend`
        if (d.serviceId) return `${b.id} already has a backend. Use render.deploy.`
        if (!d.serviceName || !d.runtime || !d.buildCommand || !d.startCommand)
          return `${b.id} needs serviceName, runtime, buildCommand and startCommand (use canvas.setField)`
        d.serviceId = 'planned'
        return null
      }
      case 'vercel.connectBackend': {
        if (b.type !== 'vercel') return `${b.id} is not a Vercel block`
        const back = feeder(b.id, 'render')
        if (!back)
          return `${b.id} needs a line from a Render block (canvas.connect render -> vercel)`
        if (!(back.data as { serviceId?: string }).serviceId)
          return `${back.id} has no backend yet. Use render.create first.`
        if (!feeder(b.id, 'github')) return `${b.id} needs a GitHub block connected to it`
        return null
      }
      case 'render.deploy': {
        if (b.type !== 'render') return `${b.id} is not a Render block`
        if (!d.serviceId) return `${b.id} has no backend yet. Use render.create first.`
        return null
      }
      default: {
        if (b.type !== 'secrets') return `${b.id} is not a Secrets block`
        if (s.name !== 'secrets.remove' || s.input.local !== false) {
          if (!feeder(b.id, 'code')) return `${b.id} needs a Code block connected to it`
        }
        const want = s.input.target as string | undefined
        const targets = want ? [want] : ['vercel', 'render']
        const hasTarget = es.some(
          (x) => x.source === b.id && targets.includes(block(x.target)?.type ?? '')
        )
        if (s.name === 'secrets.sync' && !hasTarget)
          return `${b.id} needs a line to a set-up ${want === 'render' ? 'Render' : 'Vercel or Render'} block`
        return null
      }
    }
  }

  const out: Step[] = []
  for (const s of steps) {
    if (s.status === 'error') {
      out.push(s)
      continue
    }
    try {
      if (s.kind === 'world') {
        const problem = worldCheck(s)
        if (problem) throw new Error(problem)
      } else {
        if (
          s.name === 'canvas.connect' &&
          es.some((x) => x.source === s.input.from && x.target === s.input.to)
        ) {
          continue // already connected: nothing to do
        }
        const def = (cmd.commands as Record<string, CommandDef>)[s.name]
        await def.run(def.input.parse(s.input), ctx)
      }
      out.push(s)
    } catch (err) {
      out.push({ ...s, status: 'error', error: cmd.cleanError(err) })
    }
  }
  return out
}

// ───────────── Completeness: did the plan do what was asked? ─────────────

// Models sometimes just stop halfway. These checks catch an unfinished plan
// so the repair round can ask for the rest.
export function planGaps(message: string, steps: Step[], edges: Edge[]): string[] {
  const gaps: string[] = []
  const has = (name: string): boolean => steps.some((s) => s.name === name)

  // Every new block (except Code) needs a line coming into it
  for (const s of steps) {
    if (s.name !== 'canvas.addBlock' || s.input.type === 'code') continue
    const id = String(s.input.id)
    const fed =
      edges.some((e) => e.target === id) ||
      steps.some((t) => t.name === 'canvas.connect' && t.input.to === id)
    if (!fed) gaps.push(`${id} was added but nothing connects to it`)
  }

  // What the user asked for must actually happen
  const wantsDeploy = /\b(deploy|go live|online|host it|publish)\b/i.test(message)
  const wantsPush = /\b(push|upload|(put|get) .{0,30}on github)\b/i.test(message)
  if (wantsDeploy && !has('vercel.deploy')) {
    gaps.push('The user asked to deploy, but the plan has no vercel.deploy step at the end')
  }
  const addsGithub = steps.some((s) => s.name === 'canvas.addBlock' && s.input.type === 'github')
  if ((wantsPush || wantsDeploy) && addsGithub && !has('github.push')) {
    gaps.push('The plan adds a GitHub block but never runs github.push')
  }
  return gaps
}

// ───────────── Planning (shared by the chat and the evals) ─────────────

type Turn = { role: 'user' | 'assistant'; content: string }

export async function planFor(
  message: string,
  nodes: Node[],
  edges: Edge[],
  past: Turn[] = []
): Promise<{ text: string; steps: Step[]; repaired: boolean; debug: string }> {
  let debug = ''
  type Attempt = { text: string; steps: Step[]; cutOff: boolean }
  const ask = async (messages: Turn[]): Promise<Attempt> => {
    const result = await window.oneroof.ai.plan({
      system: systemPrompt(nodes, edges),
      messages,
      tools: cmd.describeCommands(),
      takenIds: nodes.map((n) => n.id)
    })
    debug += `${debug ? ' → ' : ''}${result.rounds} round(s), stopped: ${result.finish || '?'}`
    layout(result.steps, nodes)
    return {
      text: result.text,
      steps: await dryRun(toSteps(result.steps), nodes, edges),
      cutOff: result.finish === 'cut-off'
    }
  }

  // A cut-off plan is a reported problem, never silently accepted
  const issuesOf = ({ steps, cutOff }: Attempt): string[] => [
    ...(cutOff
      ? ['The plan was cut off before it finished. Send the whole plan in fewer replies.']
      : []),
    ...steps.filter((s) => s.status === 'error').map((s) => `${s.label}: ${s.error}`),
    ...planGaps(message, steps, edges)
  ]

  const first = [...past, { role: 'user' as const, content: message }]
  const plan = await ask(first)
  const issues = issuesOf(plan)
  if (issues.length === 0) return { text: plan.text, steps: plan.steps, repaired: false, debug }

  // Self-repair: tell the AI exactly what's wrong or missing, and let it fix the plan once
  const problems = issues.map((i) => `- ${i}`).join('\n')
  const fixed = await ask([
    ...first,
    {
      role: 'assistant',
      content: `${plan.text}\nPlanned steps:\n${plan.steps.map((s) => `- ${s.name} ${JSON.stringify(s.input)}`).join('\n')}`
    },
    {
      role: 'user',
      content: `oneroof checked the plan and found these problems:\n${problems}\nSend the complete corrected plan (all steps again, as tool calls). If something needs the user first (like choosing a folder), leave that out and tell them.`
    }
  ])
  // Keep whichever attempt has fewer problems
  const best = issuesOf(fixed).length <= issues.length ? fixed : plan
  return { text: best.text, steps: best.steps, repaired: best === fixed, debug }
}

// ───────────── Talking ─────────────

export async function send(text: string, nodes: Node[], edges: Edge[]): Promise<void> {
  const message = text.trim()
  if (!message || useAi.getState().thinking) return
  const past = history()
  addItem({ role: 'user', text: message })
  useAi.setState({ thinking: true })
  try {
    const { text: replyText, steps } = await planFor(message, nodes, edges, past)
    const reply = replyText || (steps.length ? 'Here is the plan.' : 'Nothing to do here.')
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
