import { useEffect, useState } from 'react'
import { BlockIcon } from '../nodes/icons'

// A short look around before picking a folder: tabs, blocks and lines, and the
// quick tab. Three small moving pictures, each replayed when you arrive on it.

const SLIDES = [
  {
    title: 'One canvas for each project',
    text: 'Every project gets its own canvas. Switch between them with the tabs at the top, and find the rest in the Projects panel.'
  },
  {
    title: 'Blocks do the work, lines connect them',
    text: 'Each block does one job. A line says where things go: your folder’s code is saved to GitHub, and from there your website goes to Vercel and your backend to Render. oneroof lays them out for you.'
  },
  {
    title: 'Put it online from anywhere',
    text: 'Press Put it online on a project, or open the quick tab with a shortcut, or the little pill at the top of your screen, to save and update without opening oneroof.'
  }
]

export default function SetupTour({ onDone }: { onDone: () => void }): React.JSX.Element {
  const [i, setI] = useState(0)
  const [shortcut, setShortcut] = useState('Ctrl+Shift+O')
  useEffect(() => {
    window.oneroof.quick
      .getSettings()
      .then((s) => setShortcut(s.label))
      .catch(() => {})
  }, [])

  // Arrow keys move through the tour
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'ArrowRight') setI((n) => Math.min(n + 1, SLIDES.length - 1))
      if (e.key === 'ArrowLeft') setI((n) => Math.max(n - 1, 0))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const last = i === SLIDES.length - 1
  const s = SLIDES[i]
  return (
    <section className="setup-body tour">
      <div className="tour-stage" key={i} aria-hidden="true">
        {i === 0 && <TabsPicture />}
        {i === 1 && <BlocksPicture />}
        {i === 2 && <QuickPicture shortcut={shortcut} />}
      </div>
      <div className="tour-text" aria-live="polite">
        <h1>{s.title}</h1>
        <p>{s.text}</p>
      </div>
      <footer className="setup-foot">
        <div className="tour-nav" role="tablist" aria-label="Tour">
          {SLIDES.map((sl, k) => (
            <button
              key={sl.title}
              role="tab"
              aria-selected={k === i}
              aria-label={sl.title}
              className={k === i ? 'is-on' : ''}
              onClick={() => setI(k)}
            />
          ))}
        </div>
        <div className="tour-buttons">
          {i > 0 && (
            <button className="btn btn--ghost" onClick={() => setI(i - 1)}>
              Back
            </button>
          )}
          <button className="btn btn--primary" onClick={() => (last ? onDone() : setI(i + 1))}>
            {last ? 'Pick my folder' : 'Next'}
          </button>
        </div>
      </footer>
    </section>
  )
}

// Tabs along the top; the highlighted one moves and the canvas under it changes
function TabsPicture(): React.JSX.Element {
  const tabs = ['portfolio', 'shop-api', 'blog']
  return (
    <div className="tp">
      <div className="tp-bar">
        {tabs.map((t, k) => (
          <span key={t} className={`tp-tab tp-tab--${k}`}>
            {t}
          </span>
        ))}
        <span className="tp-plus">+</span>
      </div>
      <div className="tp-canvas">
        {tabs.map((t, k) => (
          <div key={t} className={`tp-scene tp-scene--${k}`}>
            <BlockIcon type="code" size={30} />
            <i className="tp-line" />
            <BlockIcon type="github" size={30} />
            {k !== 2 && <i className="tp-line" />}
            {k === 0 && <BlockIcon type="vercel" size={30} />}
            {k === 1 && <BlockIcon type="render" size={30} />}
          </div>
        ))}
      </div>
    </div>
  )
}

// Code → GitHub → Vercel and Render, the lines drawing one after another
function BlocksPicture(): React.JSX.Element {
  const block = (
    type: string,
    label: string,
    x: number,
    y: number,
    delay: number
  ): React.JSX.Element => (
    // The outer group places the block; the inner one animates (a CSS
    // animation would otherwise replace the SVG position)
    <g transform={`translate(${x} ${y})`}>
      <g className="bp-block" style={{ animationDelay: `${delay}s` }}>
        <rect
          x="-50"
          y="-22"
          width="100"
          height="44"
          rx="12"
          className={`bp-card bp-card--${type}`}
        />
        <foreignObject x="-42" y="-14" width="28" height="28">
          <BlockIcon type={type} size={28} />
        </foreignObject>
        <text x="-8" y="5" className="bp-label">
          {label}
        </text>
      </g>
    </g>
  )
  return (
    <svg className="bp" viewBox="0 0 480 170" role="img">
      <path className="bp-wire" style={{ animationDelay: '0.45s' }} d="M120 85 H170" />
      <path
        className="bp-wire"
        style={{ animationDelay: '0.95s' }}
        d="M270 85 C 300 85, 300 40, 330 40"
      />
      <path
        className="bp-wire"
        style={{ animationDelay: '1.25s' }}
        d="M270 85 C 300 85, 300 130, 330 130"
      />
      {block('code', 'Folder', 70, 85, 0.1)}
      {block('github', 'GitHub', 220, 85, 0.6)}
      {block('vercel', 'Website', 380, 40, 1.15)}
      {block('render', 'Backend', 380, 130, 1.45)}
      <text className="bp-note" x="145" y="72" style={{ animationDelay: '0.7s' }}>
        saves
      </text>
      <text className="bp-note" x="292" y="30" style={{ animationDelay: '1.3s' }}>
        online
      </text>
    </svg>
  )
}

// The pill at the top of the screen, then the quick tab dropping out of it
function QuickPicture({ shortcut }: { shortcut: string }): React.JSX.Element {
  return (
    <div className="qp">
      <div className="qp-screen">
        <span className="qp-pill" />
        <div className="qp-panel">
          <div className="qp-row">
            <BlockIcon type="code" size={24} />
            <span className="qp-name">
              portfolio<small>Live</small>
            </span>
            <span className="qp-btn">Save and update</span>
          </div>
          <div className="qp-row">
            <BlockIcon type="code" size={24} />
            <span className="qp-name">
              shop-api<small>Live</small>
            </span>
            <span className="qp-btn">Save and update</span>
          </div>
        </div>
      </div>
      <kbd className="qp-kbd">{shortcut}</kbd>
    </div>
  )
}
