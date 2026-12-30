import { useEffect, useState } from 'react'
import Logo from './Logo'
import SetupTour from './SetupTour'
import { BlockIcon } from '../nodes/icons'
import { cleanError } from '../commands'
import { describePlan, type ProjectScan } from '../setup/smartCanvas'

// First run: pick a folder, connect only the accounts that project needs,
// get a ready canvas. Also opened later (at the folder step) to put another
// folder online. Accounts are asked for when they're needed, with the reason,
// never all up front.

export type SetupStart = 'welcome' | 'folder'
type Step = 'welcome' | 'tour' | 'folder'

type Account = {
  state: 'checking' | 'out' | 'busy' | 'in'
  who?: string
  note?: string
  error?: string
}

export default function SetupWizard({
  start,
  onClose,
  onBuild
}: {
  start: SetupStart
  onClose: () => void
  // Hands the folder back: the canvas builds it once this window has closed
  onBuild: (folderPath: string, scan: ProjectScan, goOnline: boolean) => void
}): React.JSX.Element {
  const [step, setStep] = useState<Step>(start)
  const [github, setGithub] = useState<Account>({ state: 'checking' })
  const [vercel, setVercel] = useState<Account>({ state: 'checking' })
  const [render, setRender] = useState<Account>({ state: 'checking' })

  useEffect(() => {
    window.oneroof.github
      .getUser()
      .then((u) => setGithub(u ? { state: 'in', who: u.login } : { state: 'out' }))
      .catch(() => setGithub({ state: 'out' }))
    window.oneroof.vercel
      .getUser()
      .then((u) => setVercel(u ? { state: 'in', who: u.username } : { state: 'out' }))
      .catch(() => setVercel({ state: 'out' }))
    window.oneroof.render
      .getUser()
      .then((u) => setRender(u ? { state: 'in', who: u.name } : { state: 'out' }))
      .catch(() => setRender({ state: 'out' }))
  }, [])

  // Esc closes, like any dialog
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const steps: Step[] = start === 'welcome' ? ['welcome', 'tour', 'folder'] : ['folder']

  return (
    <div className="setup-backdrop" role="dialog" aria-modal="true" aria-label="Set up oneroof">
      <div className="setup">
        <header className="setup-head">
          {steps.length > 1 && (
            <ol className="setup-dots" aria-label="Progress">
              {steps.map((s) => (
                <li key={s} className={s === step ? 'is-on' : ''} />
              ))}
            </ol>
          )}
          <button className="setup-skip" onClick={onClose}>
            {step === 'welcome' ? 'Skip setup' : 'Close'}
          </button>
        </header>

        {step === 'welcome' && (
          <section className="setup-body setup-welcome">
            <Logo size={64} />
            <h1>Let&apos;s put your project online</h1>
            <p>
              Pick your project folder. oneroof looks inside, asks only for the accounts that
              project needs, and puts it online with one button. About two minutes.
            </p>
            <button className="btn btn--primary setup-main" onClick={() => setStep('tour')}>
              Show me around
            </button>
            <button className="btn-link" onClick={() => setStep('folder')}>
              Skip to picking a folder
            </button>
          </section>
        )}

        {step === 'tour' && <SetupTour onDone={() => setStep('folder')} />}

        {step === 'folder' && (
          <FolderStep
            accounts={{ github, setGithub, vercel, setVercel, render, setRender }}
            onBuild={onBuild}
          />
        )}
      </div>
    </div>
  )
}

function Row({
  type,
  name,
  what,
  state,
  children
}: {
  type: string
  name: string
  what: string
  state: Account
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className={`setup-account${state.state === 'in' ? ' is-in' : ''}`}>
      <BlockIcon type={type} size={38} />
      <div className="setup-account-text">
        <strong>{name}</strong>
        <span>{state.state === 'in' ? `Connected as ${state.who}` : what}</span>
        {state.note && state.state === 'busy' && <span className="setup-note">{state.note}</span>}
        {state.error && <span className="setup-error">{state.error}</span>}
      </div>
      <div className="setup-account-action">
        {state.state === 'in' ? (
          <span className="setup-check" aria-label="Connected">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path
                d="m3 7.4 2.6 2.6L11 4.4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
        ) : (
          children
        )}
      </div>
    </div>
  )
}

type RowProps = { state: Account; setState: (a: Account) => void; why?: string }

function GithubRow({ state, setState, why }: RowProps): React.JSX.Element {
  const [code, setCode] = useState<string | null>(null)
  async function connect(): Promise<void> {
    try {
      setState({ state: 'busy', note: 'Opening GitHub…' })
      const { userCode } = await window.oneroof.github.startSignIn()
      setCode(userCode)
      setState({
        state: 'busy',
        note: 'GitHub opened in your browser. Paste this code there (it’s already copied).'
      })
      const user = await window.oneroof.github.finishSignIn()
      setCode(null)
      setState(
        user
          ? { state: 'in', who: user.login }
          : { state: 'out', error: 'Could not read your GitHub profile' }
      )
    } catch (err) {
      setCode(null)
      setState({ state: 'out', error: cleanError(err, 'GitHub sign-in did not finish') })
    }
  }
  return (
    <Row type="github" name="GitHub" what={why ?? 'Keeps a safe copy of your code'} state={state}>
      {state.state === 'busy' ? (
        <div className="setup-busy">
          {code && <span className="device-code setup-code">{code}</span>}
          <button className="btn-link" onClick={() => window.oneroof.github.cancelSignIn()}>
            Cancel
          </button>
        </div>
      ) : (
        <button
          className="btn btn--secondary"
          disabled={state.state === 'checking'}
          onClick={connect}
        >
          Connect
        </button>
      )}
    </Row>
  )
}

function VercelRow({ state, setState, why }: RowProps): React.JSX.Element {
  async function connect(): Promise<void> {
    try {
      setState({
        state: 'busy',
        note: 'Vercel opened in your browser. Pick your account and press Connect.'
      })
      await window.oneroof.vercel.startSignIn()
      const user = await window.oneroof.vercel.finishSignIn()
      setState(
        user
          ? { state: 'in', who: user.username }
          : { state: 'out', error: 'Could not read your Vercel account' }
      )
    } catch (err) {
      setState({ state: 'out', error: cleanError(err, 'Vercel sign-in did not finish') })
    }
  }
  return (
    <Row type="vercel" name="Vercel" what={why ?? 'Puts websites online'} state={state}>
      {state.state === 'busy' ? (
        <button className="btn-link" onClick={() => window.oneroof.vercel.cancelSignIn()}>
          Cancel
        </button>
      ) : (
        <button
          className="btn btn--secondary"
          disabled={state.state === 'checking'}
          onClick={connect}
        >
          Connect
        </button>
      )}
    </Row>
  )
}

function RenderRow({ state, setState, why }: RowProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [key, setKey] = useState('')
  async function getKey(): Promise<void> {
    setOpen(true)
    const user = await window.oneroof.render.openKeys().catch(() => null)
    if (user) {
      setOpen(false)
      setState({ state: 'in', who: user.name })
    }
  }
  async function save(): Promise<void> {
    try {
      setState({ state: 'busy', note: 'Checking the key…' })
      const user = await window.oneroof.render.setKey(key.trim())
      setKey('')
      setOpen(false)
      setState({ state: 'in', who: user.name })
    } catch (err) {
      setState({ state: 'out', error: cleanError(err, "Render didn't accept that key") })
    }
  }
  return (
    <>
      <Row type="render" name="Render" what={why ?? 'Runs backends, free plan'} state={state}>
        {!open && (
          <button
            className="btn btn--secondary"
            disabled={state.state === 'checking'}
            onClick={() => void getKey()}
          >
            Connect
          </button>
        )}
      </Row>
      {open && state.state !== 'in' && (
        <div className="setup-render-key">
          <p>
            Render opened in your browser. Create an API key there and <strong>copy it</strong>:
            oneroof picks it up by itself. Or paste it here. It&apos;s stored encrypted on this
            computer.{' '}
            <button className="btn-link" onClick={() => void getKey()}>
              Open Render again
            </button>
          </p>
          <div className="setup-render-row">
            <input
              type="password"
              placeholder="rnd_…"
              value={key}
              autoFocus
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && key.trim() && save()}
            />
            <button
              className="btn btn--secondary"
              disabled={!key.trim() || state.state === 'busy'}
              onClick={save}
            >
              Save key
            </button>
          </div>
        </div>
      )}
    </>
  )
}

type Accounts = {
  github: Account
  setGithub: (a: Account) => void
  vercel: Account
  setVercel: (a: Account) => void
  render: Account
  setRender: (a: Account) => void
}

function FolderStep({
  accounts,
  onBuild
}: {
  accounts: Accounts
  // Hands the folder back: the canvas builds it once this window has closed
  onBuild: (folderPath: string, scan: ProjectScan, goOnline: boolean) => void
}): React.JSX.Element {
  const [folder, setFolder] = useState<string | null>(null)
  const [scan, setScan] = useState<ProjectScan | null>(null)
  const [busy, setBusy] = useState<'scan' | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function choose(): Promise<void> {
    setError(null)
    const picked = await window.oneroof.pickFolder()
    if (!picked) return
    setFolder(picked.folderPath)
    setScan(null)
    setBusy('scan')
    try {
      const found: ProjectScan = await window.oneroof.project.scan(picked.folderPath)
      // Already online? Find its Vercel project and Render service, to reuse them
      if (found.remote) {
        found.existing = await window.oneroof.project
          .findExisting(`${found.remote.owner}/${found.remote.repo}`)
          .catch(() => undefined)
      }
      setScan(found)
    } catch (err) {
      setError(cleanError(err, "Couldn't look inside that folder"))
    } finally {
      setBusy(null)
    }
  }

  function build(goOnline: boolean): void {
    if (folder && scan) onBuild(folder, scan, goOnline)
  }

  // Only the accounts this folder needs, each with the reason
  const needs = scan
    ? [
        {
          id: 'github',
          why: scan.remote
            ? `To save your code to ${scan.remote.owner}/${scan.remote.repo}`
            : 'To keep a safe copy of your code',
          done: accounts.github.state === 'in'
        },
        ...(scan.website
          ? [
              {
                id: 'vercel',
                why: `To put your ${scan.website.framework} online`,
                done: accounts.vercel.state === 'in'
              }
            ]
          : []),
        ...(scan.backend
          ? [
              {
                id: 'render',
                why: `To run your ${scan.backend.framework} backend`,
                done: accounts.render.state === 'in'
              }
            ]
          : [])
      ]
    : []
  const missing = needs.filter((n) => !n.done)
  const ready = !!scan && missing.length === 0

  const heads: string[] = []
  if (scan?.appKind) {
    heads.push(
      `This looks like a ${scan.appKind}. Those run on people's devices, not on a web host, so oneroof will keep it safe on GitHub. If part of it is a website, pick that folder instead.`
    )
  } else if (scan && !scan.website && !scan.backend && !scan.websiteElsewhere) {
    heads.push(
      "oneroof didn't find a website (index.html or a site's package.json at the top) or a backend (in backend/, server/ or api/), so it will just save the code to GitHub."
    )
  }
  if (scan?.websiteElsewhere && !scan.website) {
    heads.push(
      `There's a website in ${scan.websiteElsewhere}/. oneroof puts websites online from the top of the folder for now, so pick ${scan.websiteElsewhere}/ itself if that's what you want online.`
    )
  }

  return (
    <section className="setup-body">
      <h1>Which folder do you want to put online?</h1>
      <p className="setup-lede">
        Pick the folder your project lives in, the one your editor or AI tool has open.
      </p>

      <button
        className={`setup-folder${folder ? ' has-folder' : ''}`}
        onClick={choose}
        disabled={!!busy}
      >
        <BlockIcon type="code" size={40} />
        <span className="setup-folder-text">
          <strong>
            {scan?.name ?? (folder ? folder.split(/[\\/]/).pop() : 'Choose a folder')}
          </strong>
          <span>{folder ?? 'Opens your folder picker'}</span>
        </span>
        <span className="setup-folder-change">{folder ? 'Change' : 'Browse'}</span>
      </button>

      {busy === 'scan' && <p className="setup-scanning">Looking inside…</p>}

      {scan && (
        <div className="setup-found">
          <h2>Here&apos;s what oneroof will set up</h2>
          <ul>
            {describePlan(scan).map((line) => (
              <li key={line}>
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                  <path
                    d="m3 7.4 2.6 2.6L11 4.4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                {line}
              </li>
            ))}
          </ul>
          {heads.map((h) => (
            <p key={h} className="setup-heads-up">
              {h}
            </p>
          ))}
        </div>
      )}
      {scan && (
        <div className="setup-needs">
          <h2>
            {missing.length === 0
              ? 'Accounts: all connected'
              : missing.length === needs.length
                ? `Connect ${needs.length === 1 ? 'one account' : `${needs.length} accounts`} for this project`
                : `Connect ${missing.length === 1 ? 'one more account' : `${missing.length} more accounts`}`}
          </h2>
          <div className="setup-accounts">
            {needs.map((n) =>
              n.id === 'github' ? (
                <GithubRow
                  key={n.id}
                  state={accounts.github}
                  setState={accounts.setGithub}
                  why={n.why}
                />
              ) : n.id === 'vercel' ? (
                <VercelRow
                  key={n.id}
                  state={accounts.vercel}
                  setState={accounts.setVercel}
                  why={n.why}
                />
              ) : (
                <RenderRow
                  key={n.id}
                  state={accounts.render}
                  setState={accounts.setRender}
                  why={n.why}
                />
              )
            )}
          </div>
        </div>
      )}
      {error && <p className="setup-error">{error}</p>}

      <footer className="setup-foot">
        {/* Setting up never saves or pushes anything: the checklist opens and
            waits for the person to press its button, after they've looked */}
        <p className="setup-foot-note">
          Nothing is saved to GitHub or put online until you press the button yourself.
        </p>
        <button
          className="btn btn--primary setup-go"
          disabled={!scan || !!busy}
          title={scan && !ready ? 'You can connect the accounts later, too' : undefined}
          onClick={() => build(false)}
        >
          Set it up
        </button>
      </footer>
    </section>
  )
}
