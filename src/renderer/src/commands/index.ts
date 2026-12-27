import { z } from 'zod'
import { getCanvas, type CommandDef } from './core'
import { record } from './history'
import { canvasCommands } from './canvas'
import { worldCommands } from './world'

// The one list of everything oneroof can do. Buttons, keyboard shortcuts and
// (soon) the AI all go through run() below.
export const commands = { ...canvasCommands, ...worldCommands }

export type CommandName = keyof typeof commands
export type CommandInput<K extends CommandName> = z.input<(typeof commands)[K]['input']>
export type CommandOutput<K extends CommandName> = Awaited<
  ReturnType<(typeof commands)[K]['run']>
>['output']

export async function run<K extends CommandName>(
  name: K,
  input: CommandInput<K>
): Promise<CommandOutput<K>> {
  const def = commands[name] as unknown as CommandDef
  if (!def) throw new Error(`Unknown command "${name}"`)

  // Never trust input, even from our own buttons: the AI will send typos
  const parsed = def.input.safeParse(input)
  if (!parsed.success) throw new Error(`${name}: ${z.prettifyError(parsed.error)}`)

  const done = await def.run(parsed.data, getCanvas())
  if (done.undo) {
    const redoInput = (done.redoInput ?? parsed.data) as CommandInput<K>
    record({
      label: def.describe(parsed.data),
      undo: done.undo,
      redo: async () => {
        await run(name, redoInput)
      }
    })
  }
  return done.output as CommandOutput<K>
}

// Every command as an AI "tool": name, description and a JSON Schema of its input
export function describeCommands(): Array<{
  name: string
  kind: 'canvas' | 'world'
  description: string
  inputSchema: unknown
}> {
  return Object.values(commands).map((c) => ({
    name: c.name,
    kind: c.kind,
    description: c.summary,
    inputSchema: z.toJSONSchema(c.input)
  }))
}

export { bindCanvas } from './core'
export { listenForProgress, cleanError, cancelWaiting } from './world'
export {
  undo,
  redo,
  clearHistory,
  grouped,
  record,
  canUndo,
  canRedo,
  subscribe,
  historyVersion,
  recentSteps
} from './history'
export { BLOCK_TYPES, BLOCK_LABEL, type BlockType } from './canvas'
