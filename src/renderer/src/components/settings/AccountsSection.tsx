import { useEffect, useState } from 'react'
import {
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

// Which services oneroof is signed in to, with a way to sign out.
// Signing in happens in each block on the canvas, where it's needed.

type Account = { status: 'checking' | 'connected' | 'signed-out'; who?: string }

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
  const [account, setAccount] = useState<Account>({ status: 'checking' })

  useEffect(() => {
    service
      .load()
      .then((who) => setAccount(who ? { status: 'connected', who } : { status: 'signed-out' }))
      .catch(() => setAccount({ status: 'signed-out' }))
  }, [service])

  async function signOut(): Promise<void> {
    const yes = await confirmDialog({
      title: `Sign out of ${service.name}?`,
      body: `Your projects stay as they are. To save or put things online with ${service.name} again, sign in from its block on the canvas.`,
      confirmLabel: 'Sign out'
    })
    if (!yes) return
    await service.signOut()
    setAccount({ status: 'signed-out' })
  }

  return (
    <div className="settings-row">
      <ServiceLogo icon={service.icon} />
      <div className="settings-row-text">
        <strong>{service.name}</strong>
        <span>
          {account.status === 'checking'
            ? 'Checking…'
            : account.status === 'connected'
              ? `Signed in as ${account.who}`
              : `${service.what}. Sign in from its block on the canvas.`}
        </span>
      </div>
      {account.status === 'connected' && (
        <button className="btn btn--secondary" onClick={() => void signOut()}>
          Sign out
        </button>
      )}
    </div>
  )
}

export default function AccountsSection(): React.JSX.Element {
  return (
    <>
      {SERVICES.map((s) => (
        <AccountRow key={s.id} service={s} />
      ))}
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
