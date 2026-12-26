import { useSyncExternalStore } from 'react'
import * as cmd from '../../commands'
import Panel, { Soon } from './Panel'

// Real today: everything you (or the AI) changed on the canvas, newest first
export default function ActivityPanel({ onClose }: { onClose: () => void }): React.JSX.Element {
  useSyncExternalStore(cmd.subscribe, cmd.historyVersion)
  const steps = cmd.recentSteps()
  return (
    <Panel title="Activity" onClose={onClose}>
      {steps.length === 0 ? (
        <p className="hint">Changes you make on the canvas show up here, newest first.</p>
      ) : (
        <ol className="activity-list">
          {steps.map((label, i) => (
            <li key={i} className={i === 0 ? 'is-latest' : ''}>
              {label}
              {i === 0 && (
                <button className="btn-link" onClick={() => cmd.undo()}>
                  Undo
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      <Soon title="Deploy history">
        Every push and deploy with its commit, time and result, so you can see what changed and roll
        back.
      </Soon>
    </Panel>
  )
}
