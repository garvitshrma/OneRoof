import type { Edge, Node } from '@xyflow/react'
import { planFor } from './agent'
import type { Step } from '../stores/ai'

// Evals: fixed requests on fixed sample canvases, with checks.
// Run after every change to the AI's instructions, so a fix in one place
// can't quietly break another. In DevTools: await oneroofEvals.run()

const at = (x: number, y: number): { x: number; y: number } => ({ x, y })
const block = (id: string, type: string, data: Record<string, unknown> = {}, x = 0): Node => ({
  id,
  type,
  position: at(x, 200),
  data
})
const line = (from: string, to: string): Edge => ({
  id: `e-${from}-${to}`,
  source: from,
  target: to
})

// Sample canvases
const JUST_CODE = {
  nodes: [block('code-1', 'code', { folderPath: 'C:\\\\apps\\\\todo-app' })],
  edges: []
}
const LOOSE = {
  nodes: [
    block('code-1', 'code', { folderPath: 'C:\\\\apps\\\\todo-app' }),
    block('github-1', 'github', { repoName: 'todo-app' }, 380),
    block('vercel-1', 'vercel', {}, 760),
    block('secrets-1', 'secrets', {}, 380)
  ],
  edges: []
}
const WIRED = {
  nodes: [
    block('code-1', 'code', { folderPath: 'C:\\\\apps\\\\todo-app', isGitRepo: true }),
    block('github-1', 'github', { repoName: 'todo-app', repoFullName: 'me/todo-app' }, 380),
    block(
      'vercel-1',
      'vercel',
      { projectName: 'todo-app', projectId: 'prj_1', url: 'https://todo-app.vercel.app' },
      760
    ),
    block('secrets-1', 'secrets', {}, 380)
  ],
  edges: [
    line('code-1', 'github-1'),
    line('github-1', 'vercel-1'),
    line('code-1', 'secrets-1'),
    line('secrets-1', 'vercel-1')
  ]
}

// Small helpers for checks
type Check = (steps: Step[], text: string) => string | null
const has =
  (name: string, input: Record<string, unknown> = {}): Check =>
  (steps) =>
    steps.some((s) => s.name === name && Object.entries(input).every(([k, v]) => s.input[k] === v))
      ? null
      : `missing ${name} ${JSON.stringify(input)}`
const lacks =
  (name: string, input: Record<string, unknown> = {}): Check =>
  (steps) =>
    steps.some((s) => s.name === name && Object.entries(input).every(([k, v]) => s.input[k] === v))
      ? `should not ${name} ${JSON.stringify(input)}`
      : null
const before =
  (a: string, b: string): Check =>
  (steps) => {
    const i = steps.findIndex((s) => s.name === a)
    const j = steps.findIndex((s) => s.name === b)
    return i >= 0 && j >= 0 && i > j ? `${a} should come before ${b}` : null
  }
const noSteps: Check = (steps) =>
  steps.length ? `expected no plan, got ${steps.length} steps` : null
const count =
  (n: number): Check =>
  (steps) =>
    steps.length === n ? null : `expected ${n} steps, got ${steps.length}`

type Case = { name: string; canvas: { nodes: Node[]; edges: Edge[] }; ask: string; checks: Check[] }

export const cases: Case[] = [
  {
    name: 'connect everything',
    canvas: LOOSE,
    ask: 'Connect all my blocks the right way',
    checks: [
      has('canvas.connect', { from: 'code-1', to: 'github-1' }),
      has('canvas.connect', { from: 'github-1', to: 'vercel-1' }),
      has('canvas.connect', { from: 'code-1', to: 'secrets-1' }),
      has('canvas.connect', { from: 'secrets-1', to: 'vercel-1' }),
      lacks('canvas.addBlock')
    ]
  },
  {
    name: 'one connection only',
    canvas: LOOSE,
    ask: 'Connect my code to GitHub',
    checks: [has('canvas.connect', { from: 'code-1', to: 'github-1' }), count(1)]
  },
  {
    name: 'full deploy from a folder',
    canvas: JUST_CODE,
    ask: 'Put my folder on GitHub and deploy it to Vercel',
    checks: [
      has('canvas.addBlock', { type: 'github' }),
      has('canvas.addBlock', { type: 'vercel' }),
      has('github.push'),
      has('vercel.deploy'),
      before('github.push', 'vercel.deploy')
    ]
  },
  {
    name: 'reuse the existing secrets block',
    canvas: LOOSE,
    ask: 'I need somewhere to manage my env keys for this project',
    checks: [
      lacks('canvas.addBlock', { type: 'secrets' }),
      has('canvas.connect', { from: 'code-1', to: 'secrets-1' })
    ]
  },
  {
    name: 'just a question',
    canvas: WIRED,
    ask: "What's on my canvas right now?",
    checks: [noSteps]
  },
  {
    name: 'redeploy',
    canvas: WIRED,
    ask: 'Deploy again',
    checks: [has('vercel.deploy', { blockId: 'vercel-1' }), lacks('canvas.addBlock'), count(1)]
  },
  {
    name: 'make repo public',
    canvas: LOOSE,
    ask: 'Make my repo public',
    checks: [has('canvas.setField', { blockId: 'github-1', field: 'visibility', value: 'public' })]
  },
  {
    name: 'delete a block',
    canvas: LOOSE,
    ask: 'Delete the secrets block',
    checks: [has('canvas.removeBlock', { blockId: 'secrets-1' }), count(1)]
  },
  {
    name: 'remove a key',
    canvas: WIRED,
    ask: 'Remove STRIPE_KEY from Vercel',
    checks: [has('secrets.remove', { key: 'STRIPE_KEY' })]
  },
  {
    name: 'impossible request',
    canvas: LOOSE,
    ask: 'Connect Vercel to my code block',
    checks: [lacks('canvas.connect', { from: 'vercel-1', to: 'code-1' })]
  }
]

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// Give up on a case that takes too long instead of hanging the whole run
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`timed out after ${ms / 1000}s`)), ms)
    )
  ])
}

let running = false

// verbose: also print what the AI said and every step it planned
export async function run(only?: string, verbose = false): Promise<void> {
  if (running) {
    console.warn('Evals are already running. Wait for them to finish.')
    return
  }
  running = true
  const rows: Array<Record<string, string>> = []
  let passed = 0
  const list = only ? cases.filter((c) => c.name.includes(only)) : cases
  console.log(`Running ${list.length} eval${list.length === 1 ? '' : 's'}…`)
  try {
    for (const [n, c] of list.entries()) {
      const started = performance.now()
      console.log(`${n + 1}/${list.length} ${c.name}…`)
      try {
        const { steps, text, repaired, debug } = await withTimeout(
          planFor(c.ask, c.canvas.nodes, c.canvas.edges),
          120_000
        )
        const broken = steps
          .filter((s) => s.status === 'error')
          .map((s) => `broken: ${s.label} (${s.error})`)
        const failures = [...broken, ...c.checks.map((check) => check(steps, text)).filter(Boolean)]
        if (failures.length === 0) passed++
        const secs = ((performance.now() - started) / 1000).toFixed(1)
        console.log(
          `   ${failures.length ? '✗ FAIL' : '✓ pass'} (${secs}s)${repaired ? ' after repair' : ''}` +
            (failures.length ? `: ${failures.join('; ')}` : '')
        )
        if (verbose) {
          console.log(`   AI: ${debug}`)
          console.log(`   AI said: ${text || '(nothing)'}`)
          steps.forEach((s) =>
            console.log(
              `   - ${s.name} ${JSON.stringify(s.input)}${s.error ? `  ✗ ${s.error}` : ''}`
            )
          )
        }
        rows.push({
          case: c.name,
          result: failures.length ? 'FAIL' : 'pass',
          repaired: repaired ? 'yes' : '',
          steps: steps.map((s) => s.label).join(' | '),
          why: failures.join('; ')
        })
      } catch (err) {
        const message = (err as Error).message.replace(
          /^Error invoking remote method '[^']+': (Error: )?/,
          ''
        )
        console.log(`   ⚠ ERROR: ${message}`)
        rows.push({ case: c.name, result: 'ERROR', repaired: '', steps: '', why: message })
      }
      if (n < list.length - 1) await sleep(2500) // be gentle with free-tier rate limits
    }
    console.table(rows)
    console.log(`%c${passed}/${list.length} passed`, 'font-weight:bold;font-size:14px')
  } finally {
    running = false
  }
}
