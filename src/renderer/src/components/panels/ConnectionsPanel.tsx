import { useEffect, useState } from 'react'
import Panel, { Soon } from './Panel'

type Status = 'checking' | 'connected' | 'not connected'

// Real today: are GitHub and Vercel signed in? (Sign-in itself happens in the blocks.)
export default function ConnectionsPanel({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [github, setGithub] = useState<{ status: Status; who?: string }>({ status: 'checking' })
  const [vercel, setVercel] = useState<{ status: Status; who?: string }>({ status: 'checking' })
  const [render, setRender] = useState<{ status: Status; who?: string }>({ status: 'checking' })

  useEffect(() => {
    window.oneroof.github
      .getUser()
      .then((u) =>
        setGithub(u ? { status: 'connected', who: u.login } : { status: 'not connected' })
      )
      .catch(() => setGithub({ status: 'not connected' }))
    window.oneroof.vercel
      .getUser()
      .then((u) =>
        setVercel(u ? { status: 'connected', who: u.username } : { status: 'not connected' })
      )
      .catch(() => setVercel({ status: 'not connected' }))
    window.oneroof.render
      .getUser()
      .then((u) =>
        setRender(u ? { status: 'connected', who: u.name } : { status: 'not connected' })
      )
      .catch(() => setRender({ status: 'not connected' }))
  }, [])

  const row = (
    name: string,
    s: { status: Status; who?: string },
    color: string
  ): React.JSX.Element => (
    <div className="conn-row">
      <span
        className="conn-dot"
        style={{ background: s.status === 'connected' ? 'var(--ok)' : color }}
      />
      <strong>{name}</strong>
      <span className="conn-who">{s.status === 'connected' ? s.who : s.status}</span>
    </div>
  )

  return (
    <Panel title="Connections" onClose={onClose}>
      {row('GitHub', github, 'var(--line-strong)')}
      {row('Vercel', vercel, 'var(--line-strong)')}
      {row('Render', render, 'var(--line-strong)')}
      <p className="hint">Sign in or out from the GitHub, Vercel and Render blocks.</p>
      <Soon title="Supabase">Databases and auth for your app, with keys flowing into Secrets.</Soon>
      <Soon title="Google sign-in">
        Set up &quot;Sign in with Google&quot; without the console maze.
      </Soon>
    </Panel>
  )
}
