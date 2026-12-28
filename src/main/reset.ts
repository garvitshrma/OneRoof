import { app, ipcMain } from 'electron'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync
} from 'fs'
import { join } from 'path'

// "Start fresh": see oneroof the way a new user does. Nothing is deleted:
// everything oneroof keeps (projects, sign-ins, keys, settings) moves into a
// backup, and "Bring back my setup" moves it back. The moving happens at the
// next start, before any file is open, so nothing is half-saved.

const BACKUPS = 'reset-backups'
const MARKER = 'reset-pending.json'
// Chromium's own caches: rebuilt by themselves, so they stay put
const LEAVE = new Set([
  BACKUPS,
  MARKER,
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GrShaderCache',
  'ShaderCache',
  'Crashpad',
  'blob_storage',
  'Network',
  'Shared Dictionary',
  'SharedStorage',
  'lockfile',
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket'
])

type Pending = { action: 'reset' | 'restore' }

const stamp = (): string => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

function move(from: string, to: string): void {
  try {
    renameSync(from, to)
  } catch {
    cpSync(from, to, { recursive: true })
    rmSync(from, { recursive: true, force: true })
  }
}

function moveAll(fromDir: string, toDir: string): void {
  mkdirSync(toDir, { recursive: true })
  for (const name of readdirSync(fromDir)) {
    if (LEAVE.has(name)) continue
    try {
      move(join(fromDir, name), join(toDir, name))
    } catch (err) {
      console.warn('[reset] could not move', name, err)
    }
  }
}

function backups(userData: string): string[] {
  const dir = join(userData, BACKUPS)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((n) => !n.endsWith('-replaced'))
    .sort()
}

// Call at startup, after the settings folder is decided and before anything uses it
export function runPendingReset(): void {
  const userData = app.getPath('userData')
  const marker = join(userData, MARKER)
  if (!existsSync(marker)) return
  let pending: Pending | null = null
  try {
    pending = JSON.parse(readFileSync(marker, 'utf8')) as Pending
  } catch {
    /* unreadable: do nothing */
  }
  rmSync(marker, { force: true })
  if (pending?.action === 'reset') {
    moveAll(userData, join(userData, BACKUPS, stamp()))
  } else if (pending?.action === 'restore') {
    const latest = backups(userData).pop()
    if (!latest) return
    const from = join(userData, BACKUPS, latest)
    // What was made since the reset is kept too, just out of the way
    moveAll(userData, join(userData, BACKUPS, `${stamp()}-replaced`))
    moveAll(from, userData)
    try {
      rmdirSync(from) // empty now
    } catch {
      /* leave it */
    }
  }
}

function restartFor(action: Pending['action']): void {
  writeFileSync(join(app.getPath('userData'), MARKER), JSON.stringify({ action }))
  // The installed app restarts by itself. The development copy just quits:
  // restarting it would start it outside the terminal, where stopping
  // npm run dev can't reach it (and it would hold on to the one-at-a-time lock)
  if (app.isPackaged) app.relaunch()
  else console.log('\noneroof will start fresh (or restore) the next time you run npm run dev.\n')
  app.quit()
}

export function registerResetIpc(): void {
  ipcMain.handle('app:reset-info', () => {
    const latest = backups(app.getPath('userData')).pop()
    if (!latest) return { canRestore: false, packaged: app.isPackaged }
    const [d, t] = latest.split('T')
    const when = new Date(`${d}T${t.slice(0, 8).replace(/-/g, ':')}Z`)
    return {
      canRestore: true,
      since: isNaN(+when) ? null : when.getTime(),
      packaged: app.isPackaged
    }
  })
  ipcMain.handle('app:reset', () => restartFor('reset'))
  ipcMain.handle('app:restore', () => restartFor('restore'))
}
