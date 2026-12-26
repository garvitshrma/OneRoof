import type { XYPosition } from '@xyflow/react'
import * as cmd from '../../commands'
import Panel, { Soon } from './Panel'

// Real today: one template, built from the same commands the AI uses
async function websiteChain(origin: XYPosition): Promise<void> {
  await cmd.grouped('Website template', async () => {
    const at = (dx: number, dy: number): XYPosition => ({ x: origin.x + dx, y: origin.y + dy })
    const code = await cmd.run('canvas.addBlock', { type: 'code', position: at(0, 40) })
    const gh = await cmd.run('canvas.addBlock', { type: 'github', position: at(380, 0) })
    const v = await cmd.run('canvas.addBlock', { type: 'vercel', position: at(760, 20) })
    const s = await cmd.run('canvas.addBlock', { type: 'secrets', position: at(380, 360) })
    await cmd.run('canvas.connect', { from: code.blockId, to: gh.blockId })
    await cmd.run('canvas.connect', { from: gh.blockId, to: v.blockId })
    await cmd.run('canvas.connect', { from: code.blockId, to: s.blockId })
    await cmd.run('canvas.connect', { from: s.blockId, to: v.blockId })
  })
}

export default function TemplatesPanel({
  onClose,
  origin,
  onDone
}: {
  onClose: () => void
  origin: () => XYPosition
  onDone: (message: string) => void
}): React.JSX.Element {
  return (
    <Panel title="Templates" onClose={onClose}>
      <button
        className="template-card"
        onClick={() =>
          websiteChain(origin())
            .then(() => onDone('Added the website template · Ctrl+Z to undo'))
            .catch((err: Error) => onDone(err.message))
        }
      >
        <span className="template-chain" aria-hidden="true">
          <i className="c-code" />
          <i className="c-github" />
          <i className="c-vercel" />
          <i className="c-secrets" />
        </span>
        <strong>Website</strong>
        <span>Folder to GitHub to Vercel, with keys. Pick your folder and push.</span>
      </button>
      <Soon title="Full-stack app">Frontend on Vercel, database and auth on Supabase.</Soon>
      <Soon title="API server">A backend on Render with its environment keys.</Soon>
    </Panel>
  )
}
