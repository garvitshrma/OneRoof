import { setOpen } from '../../stores/ai'
import Panel, { Soon } from './Panel'

export default function SettingsPanel({ onClose }: { onClose: () => void }): React.JSX.Element {
  return (
    <Panel title="Settings" onClose={onClose}>
      <div className="settings-row">
        <div>
          <strong>AI</strong>
          <span>Provider, key and model live in the chat&apos;s ⚙ for now.</span>
        </div>
        <button className="btn btn--secondary" onClick={() => setOpen(true)}>
          Open AI
        </button>
      </div>
      <div className="settings-row">
        <div>
          <strong>Theme</strong>
          <span>Dark</span>
        </div>
      </div>
      <Soon title="Light theme">For daytime work.</Soon>
      <Soon title="Updates">Check for new versions of oneroof and install them in one click.</Soon>
      <Soon title="Keyboard shortcuts">See and change every shortcut.</Soon>
    </Panel>
  )
}
