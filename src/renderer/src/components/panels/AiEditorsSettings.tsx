import { useEffect, useState } from 'react'
import { confirmDialog } from '../confirm'

type McpState = Awaited<ReturnType<typeof window.oneroof.mcp.get>>
type Editor = 'claudeDesktop' | 'cursor' | 'claudeCode'

const EDITORS: Array<{ id: Editor; label: string; how: string }> = [
  {
    id: 'claudeDesktop',
    label: 'Claude',
    how: 'In the Claude desktop app: Settings → Developer → Edit Config. Paste this into claude_desktop_config.json (if it already lists servers, add the "oneroof" entry to them), save, and restart Claude.'
  },
  {
    id: 'cursor',
    label: 'Cursor',
    how: 'In Cursor: Settings → MCP → Add new global MCP server. Paste this into mcp.json and save.'
  },
  {
    id: 'claudeCode',
    label: 'Claude Code',
    how: 'Run this once in a terminal. It adds oneroof for all your projects.'
  }
]

// Settings → AI editors: let Claude, Cursor and Claude Code use oneroof
export default function AiEditorsSettings(): React.JSX.Element {
  const [s, setS] = useState<McpState | null>(null)
  const [editor, setEditor] = useState<Editor>('claudeDesktop')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    window.oneroof.mcp.get().then(setS)
  }, [])

  if (!s) return <></>
  const pick = EDITORS.find((e) => e.id === editor)!
  const text = s.configs[editor]

  async function copy(): Promise<void> {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  async function newKey(): Promise<void> {
    const yes = await confirmDialog({
      title: 'Make a new key?',
      body: 'Editors already connected keep working, because the bridge reads the new key by itself. Use this if you think the key got out.',
      confirmLabel: 'Make a new key'
    })
    if (yes) setS(await window.oneroof.mcp.regenerate())
  }

  return (
    <div className="ai-editors">
      <div className="settings-row">
        <div>
          <strong>Let AI editors use oneroof</strong>
          <span>
            Claude, Cursor and Claude Code can list your projects, check them and put them online.
            Anything that changes something online asks you first.
          </span>
        </div>
        <button
          className={`switch${s.enabled ? ' is-on' : ''}`}
          role="switch"
          aria-checked={s.enabled}
          aria-label="Let AI editors use oneroof"
          onClick={() => window.oneroof.mcp.setEnabled(!s.enabled).then(setS)}
        >
          <i />
        </button>
      </div>

      {s.enabled && (
        <div className="ai-editors-setup">
          <div className="segmented" role="tablist" aria-label="Editor">
            {EDITORS.map((e) => (
              <button
                key={e.id}
                role="tab"
                aria-selected={editor === e.id}
                className={editor === e.id ? 'is-active' : ''}
                onClick={() => setEditor(e.id)}
              >
                {e.label}
              </button>
            ))}
          </div>
          <p className="ai-editors-how">{pick.how}</p>
          <pre className="ai-editors-code">{text}</pre>
          <div className="ai-editors-actions">
            <button className="btn btn--secondary" onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button className="btn-link" onClick={() => void newKey()}>
              Make a new key
            </button>
          </div>
          {!s.packaged && (
            <p className="ai-editors-note">
              This is the development copy, so these paths point at it. Copy the setup from the
              installed oneroof for everyday use.
            </p>
          )}
          <p className="ai-editors-note">
            Then ask your editor something like &ldquo;put this project online with oneroof&rdquo;.
          </p>
        </div>
      )}
    </div>
  )
}
