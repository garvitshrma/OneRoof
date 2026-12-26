import { useCallback, useEffect, useRef, useState } from 'react'
import type { Edge, Node } from '@xyflow/react'
import { cleanError } from '../commands'
import { MODES, setMode, setOpen, useAi, type ChatItem, type Plan } from '../stores/ai'
import { approve, needsApproval, reject, send } from '../ai/agent'

type Settings = Awaited<ReturnType<typeof window.oneroof.ai.getSettings>>

const SUGGESTIONS = [
  'Put my folder on GitHub and deploy it to Vercel',
  'Add a Secrets block and connect it',
  'What is on my canvas right now?'
]

// Models that handle tool calling well, picked first if available
const PREFERRED = [
  'openai/gpt-oss-120b',
  'moonshotai/kimi-k2-instruct',
  'llama-3.3-70b-versatile',
  'gpt-4.1-mini',
  'gpt-4o-mini'
]

const KEY_LINKS: Record<string, string> = {
  groq: 'https://console.groq.com/keys',
  openai: 'https://platform.openai.com/api-keys',
  openrouter: 'https://openrouter.ai/keys'
}

export default function AiDock({
  nodes,
  edges
}: {
  nodes: Node[]
  edges: Edge[]
}): React.JSX.Element {
  const { items, thinking, mode, open } = useAi()
  const [settings, setSettings] = useState<Settings | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [draft, setDraft] = useState('')
  const listRef = useRef<HTMLDivElement>(null)

  const loadSettings = useCallback(async () => {
    setSettings(await window.oneroof.ai.getSettings())
  }, [])
  useEffect(() => {
    const t = setTimeout(() => void loadSettings(), 0)
    return () => clearTimeout(t)
  }, [loadSettings])

  // Ctrl+K opens and closes the chat
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen(!useAi.getState().open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Keep the newest message in view
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [items, thinking])

  const busy = thinking || items.some((it) => it.plan?.state === 'running')
  const ready = !!settings?.hasKey && !!settings.model

  function submit(text: string): void {
    if (!text.trim() || busy || !ready) return
    setDraft('')
    void send(text, nodes, edges)
  }

  if (!open) {
    return (
      <button className="ai-open" onClick={() => setOpen(true)} title="Ask AI (Ctrl+K)">
        <span aria-hidden="true">✦</span> Ask AI
      </button>
    )
  }

  return (
    <aside className="ai-dock" aria-label="AI assistant">
      <header className="ai-head">
        <span className="ai-title">
          <span aria-hidden="true">✦</span> AI
        </span>
        <select
          className="ai-mode"
          value={mode}
          onChange={(e) => setMode(e.target.value as typeof mode)}
          title={MODES.find((m) => m.id === mode)?.hint}
          aria-label="Permission mode"
        >
          {MODES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        <button
          className="ai-icon-btn"
          onClick={() => setShowSettings((v) => !v)}
          aria-label="AI settings"
          aria-pressed={showSettings}
        >
          ⚙
        </button>
        <button className="ai-icon-btn" onClick={() => setOpen(false)} aria-label="Close chat">
          ×
        </button>
      </header>
      <p className="ai-mode-hint">{MODES.find((m) => m.id === mode)?.hint}</p>

      {(showSettings || (settings && !ready)) && settings && (
        <AiSettings settings={settings} onChange={loadSettings} />
      )}

      <div className="ai-list" ref={listRef}>
        {items.length === 0 && ready && (
          <div className="ai-empty">
            <p>Tell me what you want done. I&apos;ll draw the plan on the canvas first.</p>
            {SUGGESTIONS.map((s) => (
              <button key={s} className="ai-chip" onClick={() => submit(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        {items.map((it) => (
          <Message key={it.id} item={it} mode={mode} />
        ))}
        {thinking && <div className="ai-thinking">Planning…</div>}
      </div>

      <form
        className="ai-compose"
        onSubmit={(e) => {
          e.preventDefault()
          submit(draft)
        }}
      >
        <textarea
          value={draft}
          placeholder={ready ? 'Ask oneroof to do something…' : 'Add your API key above first'}
          disabled={!ready}
          rows={2}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              submit(draft)
            }
          }}
        />
        <button className="btn btn--primary" disabled={!ready || busy || !draft.trim()}>
          Send
        </button>
      </form>
    </aside>
  )
}

function Message({
  item,
  mode
}: {
  item: ChatItem
  mode: ReturnType<typeof useAi.getState>['mode']
}): React.JSX.Element {
  return (
    <div className={`ai-msg ai-msg--${item.role}${item.error ? ' ai-msg--error' : ''}`}>
      {item.text && <p>{item.text}</p>}
      {item.plan && <PlanCard itemId={item.id} plan={item.plan} mode={mode} />}
    </div>
  )
}

const STATE_TEXT: Record<Plan['state'], string> = {
  proposed: '',
  waiting: '',
  running: 'Working…',
  done: 'Done',
  failed: 'Stopped: a step failed',
  rejected: 'Rejected'
}

function PlanCard({
  itemId,
  plan,
  mode
}: {
  itemId: string
  plan: Plan
  mode: ReturnType<typeof useAi.getState>['mode']
}): React.JSX.Element {
  const open = plan.state === 'proposed' || plan.state === 'waiting'
  const started = plan.steps.some((s) => s.status === 'done')
  return (
    <div className={`plan plan--${plan.state}`}>
      <ol className="plan-steps">
        {plan.steps.map((s, i) => (
          <li key={i} className={`plan-step is-${s.status}`}>
            <span className="plan-dot" aria-hidden="true" />
            <span className="plan-label">
              {s.label}
              {s.kind === 'world' && s.status === 'pending' && needsApproval(s, mode) && (
                <span className="plan-flag" title="Touches GitHub, Vercel or your files">
                  {' '}
                  ⚠
                </span>
              )}
              {s.error && <span className="plan-error">{s.error}</span>}
            </span>
          </li>
        ))}
      </ol>
      {open && mode === 'plan' && !plan.approved && (
        <div className="plan-actions">
          <span className="hint">Plan only. Switch the mode to run it.</span>
          <button className="btn-link" onClick={() => reject(itemId)}>
            Dismiss
          </button>
        </div>
      )}
      {open && (mode !== 'plan' || plan.approved) && (
        <div className="plan-actions">
          <button className="btn btn--primary" onClick={() => approve(itemId)}>
            {started ? 'Continue' : 'Run plan'}
          </button>
          <button className="btn btn--ghost" onClick={() => reject(itemId)}>
            Reject
          </button>
        </div>
      )}
      {STATE_TEXT[plan.state] && <div className="plan-state">{STATE_TEXT[plan.state]}</div>}
    </div>
  )
}

function AiSettings({
  settings,
  onChange
}: {
  settings: Settings
  onChange: () => Promise<void>
}): React.JSX.Element {
  const [key, setKey] = useState('')
  const [models, setModels] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!settings.hasKey) return
    window.oneroof.ai
      .listModels()
      .then(setModels)
      .catch(() => setModels([]))
  }, [settings.hasKey, settings.provider])

  async function save(patch: {
    provider?: string
    baseUrl?: string
    model?: string
  }): Promise<void> {
    await window.oneroof.ai.saveSettings(patch)
    await onChange()
  }

  async function saveKey(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const list = await window.oneroof.ai.setKey(key)
      setKey('')
      setModels(list)
      if (!settings.model) {
        const pick = PREFERRED.find((m) => list.includes(m))
        if (pick) await window.oneroof.ai.saveSettings({ model: pick })
      }
      await onChange()
    } catch (err) {
      setError(cleanError(err, 'Could not save the key'))
    } finally {
      setBusy(false)
    }
  }

  const link = KEY_LINKS[settings.provider]
  const label = settings.providers.find((p) => p.id === settings.provider)?.label

  return (
    <div className="ai-settings">
      <label className="field">
        <span className="field-label">AI provider</span>
        <select value={settings.provider} onChange={(e) => void save({ provider: e.target.value })}>
          {settings.providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>

      {settings.provider === 'custom' && (
        <label className="field">
          <span className="field-label">API address</span>
          <input
            defaultValue={settings.baseUrl}
            placeholder="https://…/v1"
            onBlur={(e) => void save({ baseUrl: e.target.value.trim() })}
          />
        </label>
      )}

      {settings.hasKey ? (
        <div className="ai-key-row">
          <span className="status status--ok">Key saved</span>
          <button
            className="btn-link"
            onClick={async () => {
              await window.oneroof.ai.clearKey()
              await onChange()
            }}
          >
            Remove
          </button>
        </div>
      ) : (
        <label className="field">
          <span className="field-label">
            {label} API key
            {link && (
              <a href={link} target="_blank" rel="noreferrer" className="ai-key-link">
                Get one
              </a>
            )}
          </span>
          <input
            type="password"
            value={key}
            placeholder="Paste your key"
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void saveKey()}
          />
          <button className="btn btn--secondary" disabled={!key || busy} onClick={saveKey}>
            {busy ? 'Checking…' : 'Save key'}
          </button>
        </label>
      )}

      {settings.hasKey && (
        <label className="field">
          <span className="field-label">Model</span>
          {models.length > 0 ? (
            <select value={settings.model} onChange={(e) => void save({ model: e.target.value })}>
              {!settings.model && <option value="">Choose a model</option>}
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          ) : (
            <input
              defaultValue={settings.model}
              placeholder="model name"
              onBlur={(e) => void save({ model: e.target.value.trim() })}
            />
          )}
        </label>
      )}

      <p className="hint">
        Your key is stored encrypted on this computer and only sent to {label}. Pick a large model:
        small ones are worse at planning.
      </p>
      {error && <div className="message message--error">{error}</div>}
    </div>
  )
}
