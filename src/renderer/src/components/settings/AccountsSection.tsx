import { useEffect, useState } from 'react'
import {
  siClaude,
  siCloudflare,
  siFirebase,
  siGithub,
  siNetlify,
  siRailway,
  siRender,
  siSupabase,
  siVercel,
  type SimpleIcon
} from 'simple-icons'
import { confirmDialog } from '../confirm'
import { cleanError } from '../../commands'
import { setClaudeOpen } from '../../stores/claude'
import { setOpen as setAiOpen } from '../../stores/ai'
import { recall, remember } from '../../stores/remember'

// A service's logo (from Simple Icons, CC0), white on its brand colour
function ServiceLogo({ icon }: { icon: SimpleIcon }): React.JSX.Element {
  return (
    <span className="account-logo" style={{ background: `#${icon.hex}` }} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="#fff">
        <path d={icon.path} />
      </svg>
    </span>
  )
}

// Services oneroof doesn't connect to yet, shown so people know what's coming
const COMING: Array<{ icon: SimpleIcon; name: string; what: string }> = [
  { icon: siSupabase, name: 'Supabase', what: 'Databases and sign-in for your app' },
  { icon: siNetlify, name: 'Netlify', what: 'Another home for websites' },
  { icon: siCloudflare, name: 'Cloudflare', what: 'Custom domains and fast sites' },
  { icon: siRailway, name: 'Railway', what: 'Another home for backends' },
  { icon: siFirebase, name: 'Firebase', what: "Google's database, sign-in and hosting" }
]

// Which services oneroof is signed in to: sign in or out right here, as well as
// from each block on the canvas. Every window hears about it (accounts:changed).

type Account =
  | { status: 'checking' }
  | { status: 'connected'; who: string }
  | { status: 'signed-out'; error?: string }
  | { status: 'waiting'; code?: string; note: string }

type Service = {
  id: 'github' | 'vercel' | 'render'
  icon: SimpleIcon
  name: string
  what: string
  load: () => Promise<string | null>
  signOut: () => Promise<unknown>
}

const SERVICES: Service[] = [
  {
    id: 'github',
    icon: siGithub,
    name: 'GitHub',
    what: 'Keeps your code safe and saves every version',
    load: async () => (await window.oneroof.github.getUser())?.login ?? null,
    signOut: () => window.oneroof.github.signOut()
  },
  {
    id: 'vercel',
    icon: siVercel,
    name: 'Vercel',
    what: 'Puts your websites online',
    load: async () => (await window.oneroof.vercel.getUser())?.username ?? null,
    signOut: () => window.oneroof.vercel.signOut()
  },
  {
    id: 'render',
    icon: siRender,
    name: 'Render',
    what: 'Runs your backends',
    load: async () => (await window.oneroof.render.getUser())?.name ?? null,
    signOut: () => window.oneroof.render.signOut()
  }
]

function AccountRow({ service }: { service: Service }): React.JSX.Element {
  const [account, setAccount] = useState<Account>(
    () => recall<Account>(`settings:${service.id}`) ?? { status: 'checking' }
  )
  const [key, setKey] = useState('') // Render: a pasted API key

  // Fresh on open, and whenever someone signs in or out anywhere in oneroof
  useEffect(() => {
    const load = (): void => {
      service
        .load()
        .then((who) =>
          setAccount(
            remember<Account>(
              `settings:${service.id}`,
              who ? { status: 'connected', who } : { status: 'signed-out' }
            )
          )
        )
        .catch(() => setAccount({ status: 'signed-out' }))
    }
    load()
    return window.oneroof.accounts.onChanged((s) => s === service.id && load())
  }, [service])

  async function signIn(): Promise<void> {
    try {
      if (service.id === 'github') {
        setAccount({ status: 'waiting', note: 'Opening GitHub…' })
        const { userCode } = await window.oneroof.github.startSignIn()
        setAccount({
          status: 'waiting',
          code: userCode,
          note: 'GitHub opened in your browser. Paste this code there (it’s already copied).'
        })
        const user = await window.oneroof.github.finishSignIn()
        setAccount(user ? { status: 'connected', who: user.login } : { status: 'signed-out' })
      } else if (service.id === 'vercel') {
        setAccount({
          status: 'waiting',
          note: 'Vercel opened in your browser. Pick your account and press Connect.'
        })
        await window.oneroof.vercel.startSignIn()
        const user = await window.oneroof.vercel.finishSignIn()
        setAccount(user ? { status: 'connected', who: user.username } : { status: 'signed-out' })
      } else {
        setAccount({
          status: 'waiting',
          note: 'Render opened in your browser. Create an API key and copy it: oneroof picks it up by itself. Or paste it here.'
        })
        const user = await window.oneroof.render.openKeys().catch(() => null)
        if (user) setAccount({ status: 'connected', who: user.name })
      }
    } catch (err) {
      setAccount({
        status: 'signed-out',
        error: cleanError(err, `${service.name} sign-in didn't finish`)
      })
    }
  }

  function cancel(): void {
    if (service.id === 'github') void window.oneroof.github.cancelSignIn()
    else if (service.id === 'vercel') void window.oneroof.vercel.cancelSignIn()
    else void window.oneroof.render.stopWatching()
    setAccount({ status: 'signed-out' })
  }

  async function saveKey(): Promise<void> {
    try {
      const user = await window.oneroof.render.setKey(key.trim())
      setKey('')
      setAccount({ status: 'connected', who: user.name })
    } catch (err) {
      setAccount({ status: 'signed-out', error: cleanError(err, "Render didn't accept that key") })
    }
  }

  async function signOut(): Promise<void> {
    const yes = await confirmDialog({
      title: `Sign out of ${service.name}?`,
      body: `Your projects stay as they are. To save or put things online with ${service.name} again, sign in here or from its block on the canvas.`,
      confirmLabel: 'Sign out'
    })
    if (!yes) return
    await service.signOut()
    setAccount({ status: 'signed-out' })
  }

  return (
    <>
      <div className="settings-row">
        <ServiceLogo icon={service.icon} />
        <div className="settings-row-text">
          <strong>{service.name}</strong>
          <span>
            {account.status === 'checking'
              ? 'Checking…'
              : account.status === 'connected'
                ? `Signed in as ${account.who}`
                : account.status === 'waiting'
                  ? account.note
                  : service.what}
          </span>
        </div>
        {account.status === 'connected' && (
          <button className="btn btn--secondary" onClick={() => void signOut()}>
            Sign out
          </button>
        )}
        {account.status === 'signed-out' && (
          <button className="btn btn--secondary" onClick={() => void signIn()}>
            Sign in
          </button>
        )}
        {account.status === 'waiting' && (
          <button className="btn-link" onClick={cancel}>
            Cancel
          </button>
        )}
      </div>
      {account.status === 'waiting' && account.code && (
        <div className="settings-row-extra">
          <span className="device-code">{account.code}</span>
        </div>
      )}
      {account.status === 'waiting' && service.id === 'render' && (
        <div className="settings-row-extra">
          <input
            type="password"
            placeholder="rnd_…"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && key.trim() && void saveKey()}
          />
          <button
            className="btn btn--secondary"
            disabled={!key.trim()}
            onClick={() => void saveKey()}
          >
            Save key
          </button>
        </div>
      )}
      {account.status === 'signed-out' && account.error && (
        <div className="settings-row-extra">
          <div className="message message--error">{account.error}</div>
        </div>
      )}
    </>
  )
}

// Claude Code: signed in with the person's own Claude account. oneroof asks
// Claude Code itself (claude auth status) and never sees the login.
type ClaudeState =
  | { status: 'checking' }
  | { status: 'missing' }
  | { status: 'out'; error?: string }
  | { status: 'in'; detail: string }
  | { status: 'waiting' }

function describe(a: Awaited<ReturnType<typeof window.oneroof.claude.account>>): ClaudeState {
  if (!a.installed) return { status: 'missing' }
  if (!a.signedIn) return { status: 'out', error: a.error }
  const how =
    a.method === 'claude.ai'
      ? `your Claude account${a.plan ? ` (${a.plan})` : ''}`
      : a.method === 'api_key' || a.method === 'api_key_helper'
        ? 'an API key'
        : a.method === 'third_party'
          ? 'a cloud provider'
          : 'your account'
  return { status: 'in', detail: `Signed in with ${how}${a.email ? ` as ${a.email}` : ''}` }
}

function ClaudeRow(): React.JSX.Element {
  const [state, setState] = useState<ClaudeState>(
    () => recall<ClaudeState>('settings:claude') ?? { status: 'checking' }
  )
  useEffect(() => {
    const load = (): void => {
      window.oneroof.claude
        .account()
        .then((a) => setState(remember('settings:claude', describe(a))))
        .catch(() => setState({ status: 'out' }))
    }
    load()
    return window.oneroof.accounts.onChanged((s) => s === 'claude' && load())
  }, [])

  async function signIn(): Promise<void> {
    setState({ status: 'waiting' })
    setState(
      describe(
        await window.oneroof.claude.signIn().catch(() => ({ installed: true, signedIn: false }))
      )
    )
  }

  async function signOut(): Promise<void> {
    const yes = await confirmDialog({
      title: 'Sign out of Claude Code?',
      body: 'This signs Claude Code out on this computer, everywhere you use it, not just in oneroof.',
      confirmLabel: 'Sign out'
    })
    if (!yes) return
    setState(describe(await window.oneroof.claude.signOut()))
  }

  // Not installed: the Claude panel has the installer (it asks first)
  const openPanel = (): void => {
    setAiOpen(false)
    setClaudeOpen(true)
  }

  return (
    <>
      <div className="settings-row">
        <ServiceLogo icon={siClaude} />
        <div className="settings-row-text">
          <strong>Claude Code</strong>
          <span>
            {state.status === 'checking'
              ? 'Checking…'
              : state.status === 'missing'
                ? 'Not installed yet. The Claude panel can install it for you.'
                : state.status === 'in'
                  ? state.detail
                  : state.status === 'waiting'
                    ? 'Claude Code opened its sign-in page in your browser. Finish there.'
                    : 'Your own Claude Code, inside oneroof, with your Claude plan'}
          </span>
        </div>
        {state.status === 'missing' && (
          <button className="btn btn--secondary" onClick={openPanel}>
            Set it up
          </button>
        )}
        {state.status === 'out' && (
          <button className="btn btn--secondary" onClick={() => void signIn()}>
            Sign in
          </button>
        )}
        {state.status === 'waiting' && (
          <button
            className="btn-link"
            onClick={() => {
              void window.oneroof.claude.cancelSignIn()
              setState({ status: 'out' })
            }}
          >
            Cancel
          </button>
        )}
        {state.status === 'in' && (
          <button className="btn btn--secondary" onClick={() => void signOut()}>
            Sign out
          </button>
        )}
      </div>
      {state.status === 'out' && state.error && (
        <div className="settings-row-extra">
          <div className="message message--error">{state.error}</div>
        </div>
      )}
    </>
  )
}

export default function AccountsSection(): React.JSX.Element {
  return (
    <>
      {SERVICES.map((s) => (
        <AccountRow key={s.id} service={s} />
      ))}
      <ClaudeRow />
      <h4 className="settings-subhead">Coming soon</h4>
      {COMING.map((c) => (
        <div key={c.name} className="settings-row is-soon">
          <ServiceLogo icon={c.icon} />
          <div className="settings-row-text">
            <strong>{c.name}</strong>
            <span>{c.what}</span>
          </div>
          <span className="soon-pill">Soon</span>
        </div>
      ))}
    </>
  )
}
