import { app, BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

// Who is signed in to each service, kept so blocks and Settings show it at
// once instead of asking GitHub, Vercel, Render or Claude every time.
export type AccountService = 'github' | 'vercel' | 'render' | 'claude'

// Fresh for 10 minutes. After that the saved answer still shows at once, and a
// fresh one is fetched behind it; windows hear about it only if it changed.
const FRESH_MS = 10 * 60_000

type Entry = { value: unknown; at: number }
let entries: Partial<Record<AccountService, Entry>> | null = null
const inflight = new Map<AccountService, Promise<unknown>>()

// Kept on disk too, so a restart shows accounts at once. Only who is signed
// in (names), never a token: those stay encrypted in their own files.
const cacheFile = (): string => join(app.getPath('userData'), 'account-cache.json')
function all(): Partial<Record<AccountService, Entry>> {
  if (!entries) {
    try {
      entries = JSON.parse(readFileSync(cacheFile(), 'utf8')) as Partial<
        Record<AccountService, Entry>
      >
    } catch {
      entries = {}
    }
  }
  return entries
}
function persist(): void {
  try {
    writeFileSync(cacheFile(), JSON.stringify(all()))
  } catch {
    // The saved copy is only a shortcut; the next check fetches again
  }
}

function tell(service: AccountService): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('accounts:changed', service)
  }
}

// Tells every oneroof window that someone signed in or out of a service, so
// blocks, Settings and the quick tab show the same thing without a restart.
// The saved answer is dropped: the next check asks the service again.
export function announceAccounts(service: AccountService): void {
  delete all()[service]
  persist()
  tell(service)
}

// The saved answer if there is one (fetching a fresh one behind it when it's
// old), or the service's answer when there isn't. One fetch at a time.
export function cachedAccount<T>(
  service: AccountService,
  fetch: () => Promise<T>,
  freshMs = FRESH_MS
): Promise<T> {
  const refresh = (): Promise<T> => {
    let p = inflight.get(service) as Promise<T> | undefined
    if (!p) {
      p = fetch()
        .then((value) => {
          const before = all()[service]
          all()[service] = { value, at: Date.now() }
          persist()
          if (before && JSON.stringify(before.value) !== JSON.stringify(value)) tell(service)
          return value
        })
        .finally(() => inflight.delete(service))
      inflight.set(service, p)
    }
    return p
  }
  const hit = all()[service]
  if (!hit) return refresh()
  if (Date.now() - hit.at > freshMs) refresh().catch(() => {}) // keep the old answer if offline
  return Promise.resolve(hit.value as T)
}
