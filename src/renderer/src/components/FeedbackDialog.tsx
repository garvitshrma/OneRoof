import { useEffect, useRef, useState } from 'react'
import { closeFeedback, useFeedback } from '../stores/feedback'
import { cleanError } from '../commands'

// "Send feedback": a friendly little window. Behind the scenes it becomes an
// issue on oneroof's GitHub repo (posted with the person's own GitHub sign-in),
// but people only see a message they send to the maker.

type Kind = 'problem' | 'idea' | 'love' | 'other'

const icon = (d: React.ReactNode): React.JSX.Element => (
  <svg
    width="26"
    height="26"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {d}
  </svg>
)

const KINDS: Array<{
  id: Kind
  title: string
  hint: string
  placeholder: string
  ask: string
  color: string
  Icon: () => React.JSX.Element
}> = [
  {
    id: 'problem',
    title: 'Something broke',
    hint: 'An error, a stuck step',
    ask: 'What went wrong?',
    placeholder: 'What were you doing, and what happened? Error messages help a lot.',
    color: '#ff8a7a',
    Icon: () =>
      icon(
        <>
          <path d="M8 8.5V7a4 4 0 0 1 8 0v1.5" />
          <rect x="6.5" y="8.5" width="11" height="11" rx="5.5" />
          <path d="M12 12v4M3.5 13h3M17.5 13h3M4.5 8.5l2 1.5M19.5 8.5l-2 1.5M4.5 18.5l2-1.5M19.5 18.5l-2-1.5" />
        </>
      )
  },
  {
    id: 'idea',
    title: 'I have an idea',
    hint: 'Something to add or change',
    ask: "What's the idea?",
    placeholder: 'What would make oneroof better for you?',
    color: '#ffd166',
    Icon: () =>
      icon(
        <>
          <path d="M9 18h6M10 21h4" />
          <path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3Z" />
        </>
      )
  },
  {
    id: 'love',
    title: 'I love something',
    hint: 'Tell what works for you',
    ask: 'What did you like?',
    placeholder: 'What made you smile? Knowing this keeps it from breaking.',
    color: '#ff7eb6',
    Icon: () =>
      icon(<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z" />)
  },
  {
    id: 'other',
    title: 'Something else',
    hint: 'A question, a thought',
    ask: "What's on your mind?",
    placeholder: 'Anything at all.',
    color: '#8fb4ff',
    Icon: () =>
      icon(
        <>
          <path d="M20 12a8 8 0 0 1-11.7 7.1L4 20l.9-4.3A8 8 0 1 1 20 12Z" />
          <path d="M8.5 12h.01M12 12h.01M15.5 12h.01" strokeWidth="2.6" />
        </>
      )
  }
]

type Phase = 'pick' | 'write' | 'sending' | 'sent'

function FeedbackWindow(): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>('pick')
  const [kind, setKind] = useState<Kind | null>(null)
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [withDetails, setWithDetails] = useState(true)
  const [details, setDetails] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState<{ url: string; number: number } | null>(null)
  const titleBox = useRef<HTMLInputElement>(null)
  const chosen = KINDS.find((k) => k.id === kind)

  useEffect(() => {
    window.oneroof.app.feedbackDetails().then(setDetails)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        closeFeedback()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  function pick(k: Kind): void {
    setKind(k)
    setPhase('write')
    setTimeout(() => titleBox.current?.focus(), 220)
  }

  async function send(): Promise<void> {
    if (!kind || !title.trim()) return
    setPhase('sending')
    setError(null)
    try {
      const result = await window.oneroof.app.sendFeedback({ kind, title, text, withDetails })
      setSent(result)
      setPhase('sent')
    } catch (err) {
      setError(cleanError(err, "That didn't go through. Try again."))
      setPhase('write')
    }
  }

  return (
    <div
      className="fb-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && phase !== 'sending') closeFeedback()
      }}
    >
      <div
        className={`fb-card fb-card--${phase}`}
        role="dialog"
        aria-modal="true"
        aria-label="Send feedback"
        style={{ '--fb-accent': chosen?.color ?? '#8fb4ff' } as React.CSSProperties}
      >
        <button className="fb-close" onClick={closeFeedback} aria-label="Close">
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <path
              d="M3 3l8 8M11 3l-8 8"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
        </button>

        {phase === 'pick' && (
          <div className="fb-step" key="pick">
            <h2>Tell Garvit what you think</h2>
            <p className="fb-sub">He reads every message himself.</p>
            <div className="fb-kinds">
              {KINDS.map((k, i) => (
                <button
                  key={k.id}
                  className="fb-kind"
                  style={
                    { '--fb-accent': k.color, animationDelay: `${i * 45}ms` } as React.CSSProperties
                  }
                  onClick={() => pick(k.id)}
                >
                  <span className="fb-kind-icon">
                    <k.Icon />
                  </span>
                  <strong>{k.title}</strong>
                  <span>{k.hint}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {(phase === 'write' || phase === 'sending') && chosen && (
          <form
            className="fb-step"
            key="write"
            onSubmit={(e) => {
              e.preventDefault()
              void send()
            }}
          >
            <button type="button" className="fb-back" onClick={() => setPhase('pick')}>
              <span className="fb-chip">
                <chosen.Icon />
                {chosen.title}
              </span>
              <span className="fb-change">Change</span>
            </button>
            <h2>{chosen.ask}</h2>
            <input
              ref={titleBox}
              className="fb-input"
              placeholder="In a few words"
              value={title}
              maxLength={120}
              onChange={(e) => setTitle(e.target.value)}
              disabled={phase === 'sending'}
            />
            <textarea
              className="fb-input fb-text"
              placeholder={chosen.placeholder}
              value={text}
              maxLength={5000}
              rows={5}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send()
              }}
              disabled={phase === 'sending'}
            />
            <label className="fb-details">
              <input
                type="checkbox"
                checked={withDetails}
                onChange={(e) => setWithDetails(e.target.checked)}
              />
              <span>
                Add the app version so problems are easier to fix
                {details && <em>{details}</em>}
              </span>
            </label>
            {error && <p className="fb-error">{error}</p>}
            <button className="fb-send" disabled={!title.trim() || phase === 'sending'}>
              <span>{phase === 'sending' ? 'Sending…' : 'Send'}</span>
              <svg
                className="fb-plane"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 3 10 14M21 3l-7 18-4-7-7-4 18-7Z" />
              </svg>
            </button>
          </form>
        )}

        {phase === 'sent' && (
          <div className="fb-step fb-done" key="sent">
            <div className="fb-check">
              <svg width="56" height="56" viewBox="0 0 56 56" aria-hidden="true">
                <circle cx="28" cy="28" r="25" />
                <path d="M17 29l7.5 7.5L39 21" />
              </svg>
            </div>
            <h2>Thank you!</h2>
            <p className="fb-sub">
              {sent?.number
                ? "Garvit got it. You'll hear back on GitHub when there's news."
                : 'Your browser opened with the message ready. Press Submit there to send it.'}
            </p>
            <div className="fb-done-actions">
              {sent?.number ? (
                <button className="fb-link" onClick={() => window.oneroof.app.openIssue(sent.url)}>
                  See your message
                </button>
              ) : null}
              <button className="fb-send" onClick={closeFeedback}>
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default function FeedbackDialog(): React.JSX.Element | null {
  const open = useFeedback((s) => s.open)
  // A fresh window each time it opens
  return open ? <FeedbackWindow /> : null
}
