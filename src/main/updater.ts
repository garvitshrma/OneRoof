import { app, BrowserWindow, ipcMain } from 'electron'
import { autoUpdater } from 'electron-updater'

// Keeps oneroof up to date by itself, like VS Code or Discord.
//
// Where updates come from: the GitHub releases of garvitshrma/oneroof-releases
// (set in electron-builder.yml under "publish"). Each release carries
// OneRoof-Setup.exe, OneRoof-Setup.exe.blockmap and latest.yml. latest.yml says
// which version is newest and the installer's SHA-512, so a damaged or swapped
// download is refused.
//
// What people see: nothing while it downloads. When it's ready, the quick tab
// and Settings say "Restart to update". If they never press it, the update
// installs the next time they quit oneroof.

export type UpdateState =
  | { state: 'idle' } // nothing checked yet (or running from source)
  | { state: 'checking' }
  | { state: 'none' } // up to date
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'ready'; version: string }
  | { state: 'error'; message: string }

const FIRST_CHECK_MS = 10_000 // let oneroof finish starting first
const EVERY_MS = 4 * 60 * 60_000 // then every 4 hours

let current: UpdateState = { state: 'idle' }
let checkedAt = 0

function publish(next: UpdateState): void {
  current = next
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('update:state', { ...current, checkedAt })
  }
}

// Updater messages are written for developers; these are for people
function friendly(err: unknown): string {
  const text = String((err as Error)?.message ?? err)
  if (/ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|net::|network/i.test(text))
    return "Couldn't reach GitHub to check for updates. oneroof will try again later."
  if (/sha512|checksum/i.test(text))
    return 'The update download was damaged, so it was thrown away. oneroof will try again later.'
  if (/latest\.yml|404/i.test(text))
    return 'The newest release is missing its update file (latest.yml).'
  return "Couldn't check for updates right now. oneroof will try again later."
}

async function check(): Promise<void> {
  // Running from source (npm run dev): there's nothing to update
  if (!app.isPackaged) return
  if (current.state === 'downloading' || current.state === 'ready') return
  try {
    await autoUpdater.checkForUpdates()
  } catch (err) {
    publish({ state: 'error', message: friendly(err) })
  }
}

export function setupUpdater(): void {
  autoUpdater.autoDownload = true // quietly, in the background
  autoUpdater.autoInstallOnAppQuit = true // ignored "Restart"? It installs on quit
  autoUpdater.allowPrerelease = false
  autoUpdater.logger = null // its log would only fill the console

  autoUpdater.on('checking-for-update', () => publish({ state: 'checking' }))
  autoUpdater.on('update-not-available', () => {
    checkedAt = Date.now()
    publish({ state: 'none' })
  })
  autoUpdater.on('update-available', (info) => {
    checkedAt = Date.now()
    publish({ state: 'downloading', version: info.version, percent: 0 })
  })
  autoUpdater.on('download-progress', (p) => {
    const version = current.state === 'downloading' ? current.version : ''
    publish({ state: 'downloading', version, percent: Math.round(p.percent) })
  })
  autoUpdater.on('update-downloaded', (info) => publish({ state: 'ready', version: info.version }))
  autoUpdater.on('error', (err) => {
    // A failed download goes back to "check later"; the next check tries again
    publish({ state: 'error', message: friendly(err) })
  })

  setTimeout(() => void check(), FIRST_CHECK_MS)
  setInterval(() => void check(), EVERY_MS)
}

export function registerUpdaterIpc(): void {
  ipcMain.handle('update:get', () => ({
    ...current,
    checkedAt,
    appVersion: app.getVersion(),
    packaged: app.isPackaged
  }))
  ipcMain.handle('update:check', async () => {
    await check()
    return { ...current, checkedAt }
  })
  // Quits oneroof, installs quietly, and opens the new version
  ipcMain.on('update:install', () => {
    if (current.state !== 'ready') return
    setImmediate(() => autoUpdater.quitAndInstall(true, true))
  })
}
