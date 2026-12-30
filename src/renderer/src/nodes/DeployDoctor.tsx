import { useEffect, useState } from 'react'
import * as cmd from '../commands'

// When a deploy fails: what went wrong in plain words, and a Fix it button when
// oneroof can fix it. The raw build log stays one click away.

type Diagnosis = NonNullable<Awaited<ReturnType<typeof window.oneroof.vercel.diagnosis>>>

type Props = {
  nodeId: string // the Vercel block
  githubId?: string // the GitHub block feeding it, for fixes that change code
  message: string // the error as it came back
  at?: number // when it failed, so a new failure is looked up again
}

export default function DeployDoctor({ nodeId, githubId, message, at }: Props): React.JSX.Element {
  const [diagnosis, setDiagnosis] = useState<Diagnosis | null>(null)
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    let gone = false
    window.oneroof.vercel
      .diagnosis(nodeId)
      .then((d) => !gone && setDiagnosis(d))
      .catch(() => {})
    return () => {
      gone = true
    }
  }, [nodeId, at])

  if (!diagnosis) return <div className="message message--error build-error">{message}</div>

  const askKey = diagnosis.fix?.kind === 'ask-key'
  const needsPush =
    diagnosis.fix?.kind === 'fix-import' || diagnosis.fix?.kind === 'install-package'
  const canFix = !!diagnosis.fix && (!needsPush || !!githubId)

  async function fix(): Promise<void> {
    setBusy(true)
    setProblem(null)
    try {
      const r = await window.oneroof.vercel.fix(nodeId, askKey ? value : undefined)
      setValue('')
      if (r.next === 'push' && githubId) {
        // Saving to GitHub starts a new deploy by itself
        await cmd.run('github.push', {
          blockId: githubId,
          message: r.commitMessage,
          noteByOneroof: true
        })
      } else {
        await cmd.run('vercel.deploy', { blockId: nodeId })
      }
    } catch (err) {
      setProblem(cmd.cleanError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="doctor">
      <div className="doctor-title">{diagnosis.title}</div>
      <p className="doctor-explain">{diagnosis.explain}</p>
      {diagnosis.where && <p className="doctor-where">In {diagnosis.where}</p>}

      {askKey && (
        <input
          className="nodrag input doctor-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={`Paste the value of ${diagnosis.fix?.name ?? 'the key'}`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      )}

      <div className="doctor-actions">
        {canFix && (
          <button
            className="nodrag btn btn--primary"
            disabled={busy || (askKey && !value.trim())}
            onClick={fix}
          >
            {busy ? 'Fixing…' : (diagnosis.fixLabel ?? 'Fix it')}
          </button>
        )}
        <button
          className="nodrag btn btn--secondary"
          disabled={busy}
          onClick={() => cmd.run('vercel.deploy', { blockId: nodeId }).catch(() => {})}
        >
          Try again
        </button>
        <button className="nodrag btn-link" onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide details' : 'Show details'}
        </button>
      </div>

      {problem && <div className="message message--error">{problem}</div>}
      {open && <pre className="build-log doctor-log">{diagnosis.details}</pre>}
    </div>
  )
}
