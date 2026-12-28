import { useEffect, useState } from 'react'
import { confirmDialog } from '../confirm'

type McpState = Awaited<ReturnType<typeof window.oneroof.mcp.get>>
type Editor = 'claudeDesktop' | 'cursor' | 'claudeCode'

const EDITORS: Array<{ id: Editor; label: string; how: string }> = [
  {
    id: 'claudeDesktop',
    label: 'Claude',
    how: 'oneroof adds itself to the Claude desktop app, keeping any other servers you have. Restart Claude afterwards.'
  },
  {
    id: 'cursor',
    label: 'Cursor',
    how: 'oneroof adds itself to Cursor for all your projects, keeping any other servers you have.'
  },
  {
    id: 'claudeCode',
    label: 'Claude Code',
    how: 'oneroof adds itself to Claude Code for all your projects. Start a new Claude Code chat afterwards.'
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
          <EditorAdd key={editor} editor={editor} label={pick.label} />
          <details className="ai-editors-manual">
            <summary>
              {editor === 'claudeCode'
                ? 'Or run the command yourself'
                : 'Or paste the setup yourself'}
            </summary>
            <pre className="ai-editors-code">{text}</pre>
          </details>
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

type EdStatus = Awaited<ReturnType<typeof window.oneroof.mcp.claudeCodeStatus>>

const statusOf = (editor: Editor): Promise<EdStatus> =>
  editor === 'claudeCode'
    ? window.oneroof.mcp.claudeCodeStatus()
    : window.oneroof.mcp.editorStatus(editor)
const addTo = (editor: Editor): Promise<EdStatus> =>
  editor === 'claudeCode'
    ? window.oneroof.mcp.addToClaudeCode()
    : window.oneroof.mcp.addToEditor(editor)

// One-click setup for the chosen editor
function EditorAdd({ editor, label }: { editor: Editor; label: string }): React.JSX.Element {
  const [st, setSt] = useState<EdStatus | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    statusOf(editor).then(setSt)
  }, [editor])

  async function add(): Promise<void> {
    setBusy(true)
    try {
      setSt(await addTo(editor))
    } finally {
      setBusy(false)
    }
  }

  if (!st) return <p className="cc-status">Looking for {label}…</p>
  if (!st.found)
    return (
      <p className="cc-status is-warn">
        {label} isn&rsquo;t on this computer, or it&rsquo;s somewhere oneroof doesn&rsquo;t know.
        Install it, or set it up by hand below.
      </p>
    )

  const done = st.added && st.pointsHere
  const checks = editor === 'claudeCode' // only Claude Code can tell us it connected
  let line: string
  let tone = ''
  if (st.error) {
    line = `Couldn't add it: ${st.error}`
    tone = ' is-warn'
  } else if (done && st.restart) {
    line = `Added to ${label}. Restart ${label} to load it.`
    tone = ' is-ok'
  } else if (done && (!checks || st.connected)) {
    line = checks ? `Added to ${label} and connected.` : `Added to ${label}.`
    tone = ' is-ok'
  } else if (done) line = `Added to ${label}, but it couldn't connect just now.`
  else if (st.added) line = `${label} is set up for another copy of oneroof. Switch it to this one.`
  else line = `Found ${label} on this computer.`

  return (
    <div className="cc-add">
      <p className={`cc-status${tone}`}>{line}</p>
      <button
        className={done ? 'btn btn--secondary' : 'btn'}
        disabled={busy}
        onClick={() => void add()}
      >
        {busy
          ? 'Adding…'
          : done
            ? 'Add again'
            : st.added
              ? 'Switch to this copy'
              : `Add to ${label}`}
      </button>
    </div>
  )
}
