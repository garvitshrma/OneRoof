import './assets/oneroof.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import QuickApp from './quick/QuickApp'
import PillApp from './quick/PillApp'
import CatchApp from './quick/CatchApp'
import { startTheme } from './theme'

// One page, three windows: the app, the quick tab and the hover pill
const view = window.location.hash.replace('#', '')
if (view === 'quick' || view === 'pill' || view === 'catch')
  document.documentElement.classList.add(`view-${view}`)
// The glass panel's corners follow the system window's corners
document.documentElement.classList.add(
  /Windows/.test(navigator.userAgent)
    ? 'os-win'
    : /Mac/.test(navigator.userAgent)
      ? 'os-mac'
      : 'os-other'
)

// The app follows the chosen theme; the quick tab and its fog stay dark
if (view !== 'quick' && view !== 'pill' && view !== 'catch') startTheme()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {view === 'quick' ? (
      <QuickApp />
    ) : view === 'pill' ? (
      <PillApp />
    ) : view === 'catch' ? (
      <CatchApp />
    ) : (
      <App />
    )}
  </StrictMode>
)
