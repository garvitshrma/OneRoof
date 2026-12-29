import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  shell,
  Tray
} from 'electron'
import { readFileSync } from 'fs'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
// 16px tray icon; Electron picks tray@2x.png by itself on high-DPI screens
import trayIcon from '../../resources/tray.png?asset'
import { writeJsonAtomic } from './storage'
import { attachPreviewHost, hidePreviewView, previewSettling } from './preview'

// The quick tab: a tray icon, a global shortcut and a thin hover pill at the
// top of the screen, all opening a small panel to save and put projects
// online without switching to oneroof. The panel does no work itself: it asks
// the main window, which runs the same checklist as the canvas.

type QuickSettings = { shortcut: string; pill: boolean; sound: boolean; toldAboutTray: boolean }
type Via = 'shortcut' | 'hover' | 'tray' | 'click'
const DEFAULTS: QuickSettings = {
  shortcut: 'CommandOrControl+Shift+O',
  pill: true,
  sound: true,
  toldAboutTray: false
}
// The panel window is a little wider than the card, for its shadow
const QUICK_WIDTH = 420
const PILL = { width: 140, height: 18 }

let main: BrowserWindow | null = null
let quick: BrowserWindow | null = null
let catcher: BrowserWindow | null = null
let pill: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let lastState: unknown = null
let settings: QuickSettings = DEFAULTS

const settingsFile = (): string => join(app.getPath('userData'), 'quick-settings.json')
function loadSettings(): QuickSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(readFileSync(settingsFile(), 'utf8')) }
  } catch {
    return { ...DEFAULTS }
  }
}
function saveSettings(): void {
  writeJsonAtomic(settingsFile(), settings)
}

// "CommandOrControl+Shift+O" → "Ctrl+Shift+O" (or Cmd on a Mac)
export const shortcutLabel = (acc: string): string =>
  acc.replace('CommandOrControl', process.platform === 'darwin' ? 'Cmd' : 'Ctrl')

function load(win: BrowserWindow, view: 'quick' | 'pill' | 'catch'): void {
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#${view}`)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'), { hash: view })
  }
}

const preload = (): string => join(__dirname, '../preload/index.js')
const alive = (w: BrowserWindow | null): w is BrowserWindow => !!w && !w.isDestroyed()

// A see-through, borderless, always-on-top window (panel, pill, click catcher)
const floating = (
  extra: Electron.BrowserWindowConstructorOptions
): Electron.BrowserWindowConstructorOptions => ({
  show: false,
  frame: false,
  transparent: true,
  resizable: false,
  movable: false,
  minimizable: false,
  maximizable: false,
  fullscreenable: false,
  alwaysOnTop: true,
  skipTaskbar: true,
  hasShadow: false,
  backgroundColor: '#00000000',
  ...extra
})

// ───── Main window ─────
function showMain(): void {
  if (!main) return
  if (main.isMinimized()) main.restore()
  main.show()
  main.focus()
}

// ───── Quick panel ─────
// Made once at start and kept hidden, so opening it is instant.
function createQuick(): BrowserWindow {
  const win = new BrowserWindow(
    floating({
      width: QUICK_WIDTH,
      height: 300,
      webPreferences: { preload: preload(), sandbox: false, backgroundThrottling: false }
    })
  )
  win.setAlwaysOnTop(true, 'pop-up-menu')
  // A project's live preview shows inside this panel
  attachPreviewHost(win, (folder) => {
    showQuick('click')
    win.webContents.send('quick:preview', { folder })
  })
  // Clicking into a panel that opened on hover keeps it open like a normal one
  win.on('focus', () => {
    hover.pinned = true
  })
  // Clicking elsewhere closes it, but not the focus wobble Windows does right
  // after a window appears
  win.on('blur', () => {
    if (keepOpen || previewSettling() || Date.now() - hover.shownAt < 300) return
    hideQuick()
  })
  win.on('hide', () => {
    if (alive(catcher)) catcher.hide()
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  load(win, 'quick')
  return win
}

// An invisible layer over the whole screen, just under the panel. Windows
// won't always tell an unfocused panel about clicks elsewhere; this layer
// catches them, so a click anywhere outside always closes the panel.
function createCatcher(): BrowserWindow {
  const win = new BrowserWindow(
    floating({
      focusable: false,
      webPreferences: { preload: preload(), sandbox: false }
    })
  )
  win.setAlwaysOnTop(true, 'floating')
  load(win, 'catch')
  return win
}

// Windows keeps the last picture of a hidden window and shows it for a frame
// when the window comes back. So before hiding, the panel and the fog are made
// invisible and given a frame to paint; the next show then starts from nothing
// and the fade-in is smooth instead of blinking.
let hideGen = 0
const NEXT_FRAME =
  'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))'

function showQuick(via: Via): void {
  hideGen++ // cancels a hide that's still waiting for its frame
  hover.open = via === 'hover'
  hover.pinned = via !== 'hover'
  hover.outSince = 0
  hover.shownAt = Date.now()
  if (!alive(quick)) quick = createQuick()
  if (!alive(catcher)) catcher = createCatcher()
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const area = display.workArea
  // Keep the size the panel last asked for (wider while it shows a preview)
  const [w, height] = quick.getSize()
  const width = Math.min(Math.max(w, QUICK_WIDTH), area.width - 20)
  quick.setBounds({
    x: Math.round(area.x + (area.width - width) / 2),
    y: area.y + 6,
    width,
    height
  })
  catcher.setBounds(display.bounds)
  // Bring the fog back and replay its fade (it was blanked before hiding)
  const gen = hideGen
  const c = catcher
  void c.webContents
    .executeJavaScript(
      `(() => { const f = document.querySelector('.catch-fog'); if (f) { f.style.opacity = ''; f.style.animation = 'none'; void f.offsetWidth; f.style.animation = '' } })()`
    )
    .catch(() => undefined)
    .then(() => {
      if (gen === hideGen && alive(c) && !keepOpen) c.showInactive()
    })
  // Opened by hover: show it without taking focus, so the app you're in keeps
  // it (Windows often snaps focus back, which used to close the panel at once).
  // Opened on purpose: focus it, ready to type.
  if (via === 'hover') quick.showInactive()
  else {
    quick.show()
    quick.focus()
  }
  quick.moveTop()
  if (alive(pill)) pill.hide()
  quick.webContents.send('quick:shown', { via })
}

function hideQuick(): void {
  hidePreviewView() // the page goes first, so it never flashes on the next show
  setKeepOpen(false)
  const gen = ++hideGen
  hover.open = false
  hover.pinned = false
  hover.armed = false // the pill waits until the mouse has left it before opening again
  const q = alive(quick) && quick.isVisible() ? quick : null
  const c = alive(catcher) && catcher.isVisible() ? catcher : null
  if (q) q.webContents.send('quick:hidden')
  if (settings.pill && alive(pill)) pill.showInactive()
  if (!q && !c) return
  const blank = (w: BrowserWindow, selector: string): Promise<unknown> =>
    w.webContents
      .executeJavaScript(
        `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el) el.style.opacity = '0'; return ${NEXT_FRAME} })()`
      )
      .catch(() => undefined)
  const painted = Promise.all([q && blank(q, '.quick'), c && blank(c, '.catch-fog')])
  const atMost = new Promise((r) => setTimeout(r, 120)) // never hang the hide
  void Promise.race([painted, atMost]).then(() => {
    if (gen !== hideGen) return // shown again meanwhile
    if (q && alive(q)) q.hide()
    if (c && alive(c)) c.hide()
  })
}

function toggleQuick(via: Via): void {
  if (alive(quick) && quick.isVisible()) hideQuick()
  else showQuick(via)
}

// ───── Hover: one place decides ─────
// Mouse events on see-through windows are unreliable on Windows (clear pixels
// let the mouse through, so it seems to arrive and leave several times). So
// oneroof watches where the cursor actually is:
//   - resting on the pill for a moment opens the panel, with one blub
//   - a panel opened that way closes once the mouse has been away from it (and
//     from the strip above it) for a moment, unless you clicked into it
//   - after it closes, the pill only opens again once the mouse has left it
const hover = {
  open: false, // the panel is showing because of a hover
  pinned: false, // you clicked into it (or opened it on purpose): it stays
  armed: true, // the pill may open the panel
  since: 0, // when the mouse arrived on the pill
  outSince: 0, // when the mouse left a hover-opened panel
  shownAt: 0,
  lastBlub: 0
}
// "Keep open" while previewing: clicks elsewhere (like in your editor) don't
// close the panel, and the fog steps aside so those clicks reach the editor
let keepOpen = false
function setKeepOpen(on: boolean): void {
  keepOpen = on
  if (alive(catcher)) {
    if (on) catcher.hide()
    else if (alive(quick) && quick.isVisible()) catcher.showInactive()
  }
  if (alive(quick)) quick.webContents.send('quick:keep-open', on)
}

const HOVER_OPEN_MS = 200
const HOVER_CLOSE_MS = 450
let hoverPoll: ReturnType<typeof setInterval> | null = null

type Box = { x: number; y: number; width: number; height: number }
const inside = (p: { x: number; y: number }, b: Box, pad = 0): boolean =>
  p.x >= b.x - pad && p.x < b.x + b.width + pad && p.y >= b.y - pad && p.y < b.y + b.height + pad

function hoverTick(): void {
  const p = screen.getCursorScreenPoint()
  const now = Date.now()
  const panelUp = alive(quick) && quick.isVisible()

  if (!panelUp) {
    const onPill = alive(pill) && pill.isVisible() && inside(p, pill.getBounds(), 2)
    if (!onPill) {
      hover.armed = true
      hover.since = 0
      return
    }
    if (!hover.armed) return
    if (!hover.since) {
      hover.since = now
      if (settings.sound && now - hover.lastBlub > 1200) {
        hover.lastBlub = now
        pill?.webContents.send('pill:blub')
      }
    } else if (now - hover.since >= HOVER_OPEN_MS) {
      hover.armed = false
      hover.since = 0
      showQuick('hover')
    }
    return
  }

  if (!hover.open || hover.pinned) return
  const panel = quick!.getBounds()
  // The panel, plus the strip between it and the top of the screen (where the pill was)
  const strip = { x: panel.x, y: panel.y - 40, width: panel.width, height: 40 }
  if (inside(p, panel, 6) || inside(p, strip)) {
    hover.outSince = 0
  } else if (!hover.outSince) {
    hover.outSince = now
  } else if (now - hover.outSince >= HOVER_CLOSE_MS) {
    hideQuick()
  }
}

function startHoverPoll(): void {
  if (!hoverPoll) hoverPoll = setInterval(hoverTick, 60)
}

// ───── Hover pill ─────
function createPill(): void {
  if (alive(pill)) return
  const area = screen.getPrimaryDisplay().workArea
  pill = new BrowserWindow(
    floating({
      width: PILL.width,
      height: PILL.height,
      x: Math.round(area.x + (area.width - PILL.width) / 2),
      y: area.y,
      focusable: false,
      // the hover sound plays without a click first
      webPreferences: {
        preload: preload(),
        sandbox: false,
        autoplayPolicy: 'no-user-gesture-required'
      }
    })
  )
  pill.setAlwaysOnTop(true, 'floating')
  pill.once('ready-to-show', () => pill?.showInactive())
  load(pill, 'pill')
  startHoverPoll()
}
function destroyPill(): void {
  if (alive(pill)) pill.destroy()
  pill = null
}

// ───── Shortcut ─────
// Ctrl + one letter or number (Cut, Copy, Paste, Save…) belongs to every app;
// taking it globally would break it everywhere. Ask for Shift or Alt too.
const CLASHES = /^CommandOrControl\+[A-Z0-9]$/i
function shortcutProblem(acc: string): string | null {
  return CLASHES.test(acc)
    ? `${shortcutLabel(acc)} is used by every app (like Cut or Copy). Add Shift or Alt, like ${shortcutLabel(acc.replace('+', '+Shift+'))}.`
    : null
}

function register(acc: string): boolean {
  try {
    return globalShortcut.register(acc, () => toggleQuick('shortcut'))
  } catch {
    return false // not a valid shortcut
  }
}

// ───── Tray ─────
function buildTrayMenu(): void {
  if (!tray) return
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open oneroof', click: showMain },
      {
        label: `Quick tab    ${shortcutLabel(settings.shortcut)}`,
        click: () => showQuick('tray')
      },
      { type: 'separator' },
      {
        label: 'Show the hover pill',
        type: 'checkbox',
        checked: settings.pill,
        click: (item) => setPill(item.checked)
      },
      { type: 'separator' },
      {
        label: 'Quit oneroof',
        click: () => {
          quitting = true
          app.quit()
        }
      }
    ])
  )
}

function setPill(on: boolean): void {
  settings = { ...settings, pill: on }
  saveSettings()
  if (on) createPill()
  else destroyPill()
  buildTrayMenu()
}

const publicSettings = (): {
  shortcut: string
  label: string
  pill: boolean
  sound: boolean
} => ({
  shortcut: settings.shortcut,
  label: shortcutLabel(settings.shortcut),
  pill: settings.pill,
  sound: settings.sound
})

export function setupQuick(mainWindow: BrowserWindow): void {
  main = mainWindow
  settings = loadSettings()

  // Closing the window keeps oneroof in the tray, so the shortcut still works
  mainWindow.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    mainWindow.hide()
    if (!settings.toldAboutTray && tray && process.platform === 'win32') {
      tray.displayBalloon({
        title: 'oneroof is still running',
        content: `Press ${shortcutLabel(settings.shortcut)} any time to save and put a project online. Quit from the tray icon.`,
        iconType: 'info'
      })
      settings = { ...settings, toldAboutTray: true }
      saveSettings()
    }
  })
  app.on('before-quit', () => {
    quitting = true
    if (hoverPoll) clearInterval(hoverPoll)
    if (alive(catcher)) catcher.destroy()
  })
  app.on('will-quit', () => globalShortcut.unregisterAll())

  tray = new Tray(nativeImage.createFromPath(trayIcon))
  tray.setToolTip('oneroof')
  tray.on('click', showMain)
  buildTrayMenu()

  // An old setting that grabs a shortcut every app needs: back to the default
  if (shortcutProblem(settings.shortcut)) {
    settings = { ...settings, shortcut: DEFAULTS.shortcut }
    saveSettings()
  }
  if (!register(settings.shortcut) && settings.shortcut !== DEFAULTS.shortcut) {
    settings = { ...settings, shortcut: DEFAULTS.shortcut }
    register(settings.shortcut)
  }

  // Ready before anyone asks, so the first open is as quick as the rest
  quick = createQuick()
  catcher = createCatcher()
  if (settings.pill) createPill()
}

export function showMainWindow(): void {
  showMain()
}

// Starting oneroof (from the Start menu, or opening it again while it runs):
// just the quick tab, like a menu-bar app, once its page is ready to draw
export function openQuickPanel(): void {
  if (!alive(quick)) quick = createQuick()
  const q = quick
  if (q.webContents.isLoading()) {
    q.webContents.once('did-finish-load', () => setTimeout(() => showQuick('click'), 150))
  } else {
    showQuick('click')
  }
}

// For the MCP endpoint: the projects the main window last published, and a
// way to hand it work (the same messages the quick tab sends)
export function getQuickState(): unknown {
  return lastState
}
export function sendToMainWindow(
  channel: 'quick:put' | 'quick:command',
  payload: unknown
): boolean {
  if (!main || main.isDestroyed()) return false
  main.webContents.send(channel, payload)
  return true
}
export function mainWindowRef(): BrowserWindow | null {
  return main && !main.isDestroyed() ? main : null
}

export function registerQuickIpc(): void {
  ipcMain.on('quick:open', () => showQuick('click')) // a click on the pill: open and focus
  ipcMain.on('quick:hide', () => hideQuick())
  ipcMain.on('quick:quit', () => {
    quitting = true
    app.quit()
  })
  ipcMain.on('quick:open-main', () => {
    hideQuick()
    showMain()
  })
  // The panel sizes its window to fit (wider when it shows a preview),
  // centred at the top of the screen it's on
  ipcMain.on('quick:resize', (_e, height: unknown, width?: unknown) => {
    if (!alive(quick) || typeof height !== 'number') return
    const [x0, y] = quick.getPosition()
    const area = screen.getDisplayMatching(quick.getBounds()).workArea
    const w =
      typeof width === 'number'
        ? Math.max(QUICK_WIDTH, Math.min(Math.round(width), area.width - 20))
        : QUICK_WIDTH
    const h = Math.max(100, Math.min(Math.round(height), area.height - 10))
    const [cw] = quick.getSize()
    const x = w === cw ? x0 : Math.round(area.x + (area.width - w) / 2)
    quick.setBounds({ x, y, width: w, height: h })
  })
  ipcMain.on('quick:keep-open', (e, on: unknown) => {
    if (!alive(quick) || e.sender !== quick.webContents) return
    setKeepOpen(on === true)
  })

  // The main window publishes the projects; the panel shows them
  ipcMain.on('quick:publish', (e, state: unknown) => {
    if (!main || e.sender !== main.webContents) return
    lastState = state
    if (alive(quick)) quick.webContents.send('quick:state', state)
  })
  ipcMain.handle('quick:get-state', () => lastState)

  // The panel asks; only the main window does the work
  ipcMain.on('quick:put', (e, req: { codeId?: unknown; message?: unknown; canvasId?: unknown }) => {
    if (!alive(quick) || e.sender !== quick.webContents || !main) return
    if (typeof req?.codeId !== 'string') return
    const message = typeof req.message === 'string' ? req.message.slice(0, 200) : undefined
    const canvasId = typeof req.canvasId === 'string' ? req.canvasId : undefined
    main.webContents.send('quick:put', { codeId: req.codeId, message, canvasId })
  })

  // Other requests from the panel for the main window: ask the AI, decide on
  // its plan, or open a project (and a block) in oneroof
  ipcMain.on('quick:to-main', (e, msg: { type?: unknown } & Record<string, unknown>) => {
    if (!alive(quick) || e.sender !== quick.webContents || !main) return
    const str = (v: unknown, max = 2000): string | undefined =>
      typeof v === 'string' ? v.slice(0, max) : undefined
    if (msg?.type === 'ask' && str(msg.text)) {
      main.webContents.send('quick:command', {
        type: 'ask',
        text: str(msg.text, 1000),
        canvasId: str(msg.canvasId, 40)
      })
    } else if (msg?.type === 'ai-decide' && str(msg.itemId)) {
      main.webContents.send('quick:command', {
        type: 'ai-decide',
        itemId: str(msg.itemId, 80),
        approve: msg.approve === true
      })
    } else if (msg?.type === 'open-ai') {
      hideQuick()
      showMain()
      main.webContents.send('quick:command', { type: 'open-ai' })
    } else if (msg?.type === 'feedback') {
      hideQuick()
      showMain()
      main.webContents.send('quick:command', { type: 'feedback' })
    } else if (msg?.type === 'focus') {
      hideQuick()
      showMain()
      main.webContents.send('quick:command', {
        type: 'focus',
        canvasId: str(msg.canvasId, 40),
        blockId: str(msg.blockId, 80)
      })
    }
  })

  ipcMain.handle('quick:get-settings', () => publicSettings())
  ipcMain.handle(
    'quick:set-settings',
    (_e, next: { shortcut?: string; pill?: boolean; sound?: boolean }) => {
      if (typeof next.sound === 'boolean' && next.sound !== settings.sound) {
        settings = { ...settings, sound: next.sound }
        saveSettings()
      }
      if (typeof next.shortcut === 'string' && next.shortcut !== settings.shortcut) {
        const problem = shortcutProblem(next.shortcut)
        if (problem) throw new Error(problem)
        const old = settings.shortcut
        globalShortcut.unregister(old)
        if (!register(next.shortcut)) {
          register(old)
          throw new Error('That shortcut is already used by another app. Try a different one.')
        }
        settings = { ...settings, shortcut: next.shortcut }
        saveSettings()
        buildTrayMenu()
      }
      if (typeof next.pill === 'boolean' && next.pill !== settings.pill) setPill(next.pill)
      return publicSettings()
    }
  )
}
