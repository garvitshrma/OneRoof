import { bringBack, openInBrowser } from './browser-sign-in'
import { BrowserWindow, clipboard, ipcMain, safeStorage, app } from 'electron'
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'fs'
import { join } from 'path'
import { announceAccounts, cachedAccount } from './accounts'

// Public OAuth App ID. Safe to ship inside the app: device flow needs no secret.
const CLIENT_ID = 'Ov23li8tgdZpXiUl5Tzj'
// Least privilege: only what we need to create and push (private) repos.
const SCOPE = 'repo'

export type GithubUser = { login: string; name: string | null; avatarUrl: string }

type DeviceCodeResponse = {
  device_code: string
  user_code: string
  verification_uri: string
  expires_in: number
  interval: number
}

// --- Token storage (main process only; never sent to the renderer) ---

const tokenFile = (): string => join(app.getPath('userData'), 'github-token.bin')

function saveToken(token: string): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure storage is not available on this computer')
  }
  writeFileSync(tokenFile(), safeStorage.encryptString(token))
}

function loadToken(): string | null {
  if (!existsSync(tokenFile())) return null
  try {
    return safeStorage.decryptString(readFileSync(tokenFile()))
  } catch {
    return null
  }
}

// Why oneroof stopped being signed in, when the person didn't sign out. GitHub
// keeps only the 10 newest sign-ins per app and person and cancels older ones,
// so signing in again and again (test builds, Start fresh) ends older sign-ins.
type SignedOut = { reason: 'revoked' | 'unreadable'; at: number }
const signedOutFile = (): string => join(app.getPath('userData'), 'github-signed-out.json')

function noteSignedOut(reason: SignedOut['reason']): void {
  try {
    writeFileSync(signedOutFile(), JSON.stringify({ reason, at: Date.now() }))
  } catch {
    /* only a note */
  }
}

function forgetSignedOut(): void {
  try {
    if (existsSync(signedOutFile())) unlinkSync(signedOutFile())
  } catch {
    /* only a note */
  }
}

function signedOutReason(): string | null {
  let note: SignedOut
  try {
    note = JSON.parse(readFileSync(signedOutFile(), 'utf8')) as SignedOut
  } catch {
    return null
  }
  const when = new Date(note.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
  return note.reason === 'revoked'
    ? `GitHub ended oneroof's sign-in (${when}). GitHub keeps only the 10 newest sign-ins per app, so signing in many times, like in test builds, ends older ones. It can also happen if oneroof's access was removed on GitHub. Signing in again fixes it.`
    : `oneroof couldn't read its saved GitHub sign-in on this computer (${when}). Signing in again fixes it.`
}

function clearToken(): void {
  if (existsSync(tokenFile())) unlinkSync(tokenFile())
  if (existsSync(userCacheFile())) unlinkSync(userCacheFile())
}

/** For other main-process modules (e.g. creating repos). */
export function getToken(): string | null {
  return loadToken()
}

// --- GitHub API helpers ---

// Who the token belongs to. null only when GitHub says the token is no longer
// valid (401); a network hiccup or a slow GitHub keeps the last known profile,
// so oneroof doesn't look signed out every time the internet blinks.
const userCacheFile = (): string => join(app.getPath('userData'), 'github-user.json')

async function fetchUser(token: string): Promise<GithubUser | null> {
  let res: Response
  try {
    res = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'oneroof'
      }
    })
  } catch {
    return cachedUser()
  }
  if (res.status === 401) return null
  if (!res.ok) return cachedUser()
  const u = await res.json()
  const user = { login: u.login, name: u.name, avatarUrl: u.avatar_url }
  try {
    writeFileSync(userCacheFile(), JSON.stringify(user))
  } catch {
    /* only a cache */
  }
  return user
}

function cachedUser(): GithubUser | null {
  try {
    return JSON.parse(readFileSync(userCacheFile(), 'utf8')) as GithubUser
  } catch {
    return null
  }
}

async function requestDeviceCode(): Promise<DeviceCodeResponse> {
  const res = await fetch('https://github.com/login/device/code', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: CLIENT_ID, scope: SCOPE })
  })
  if (!res.ok) throw new Error(`GitHub refused the sign-in request (${res.status})`)
  return res.json()
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// --- Sign-in session state (one at a time) ---

let pending: {
  device: DeviceCodeResponse
  appWindow: BrowserWindow | null
  cancelled: boolean
} | null = null

async function pollForToken(): Promise<string> {
  if (!pending) throw new Error('No sign-in in progress')
  const session = pending
  let interval = session.device.interval * 1000
  const deadline = Date.now() + session.device.expires_in * 1000

  while (Date.now() < deadline) {
    await sleep(interval)
    if (session.cancelled) throw new Error('Sign-in cancelled')

    const res = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        device_code: session.device.device_code,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
      })
    })
    const data = await res.json()

    if (data.access_token) return data.access_token
    if (data.error === 'authorization_pending') continue // user hasn't approved yet
    if (data.error === 'slow_down') {
      interval += 5000 // GitHub asked us to poll less often (rate limiting)
      continue
    }
    if (data.error === 'access_denied') throw new Error('You cancelled the authorization on GitHub')
    if (data.error === 'expired_token') break
    throw new Error(data.error_description || data.error || 'Unknown sign-in error')
  }
  throw new Error('The sign-in code expired. Please try again.')
}

// --- IPC handlers ---

export function registerGithubIpc(): void {
  // Who is signed in? (null if nobody, or if the saved token stopped working)
  ipcMain.handle('github:get-user', () => cachedAccount('github', currentUser))

  async function currentUser(): Promise<Awaited<ReturnType<typeof fetchUser>>> {
    const token = loadToken()
    if (!token) {
      // A saved sign-in this computer can't open any more
      if (existsSync(tokenFile())) {
        noteSignedOut('unreadable')
        clearToken()
      }
      return null
    }
    const user = await fetchUser(token)
    if (!user) {
      // GitHub said this sign-in no longer works (401): note why, and drop it
      noteSignedOut('revoked')
      clearToken()
    }
    return user
  }

  // Why oneroof isn't signed in any more, in words (null: never signed in, or signed out on purpose)
  ipcMain.handle('github:signed-out-reason', () => signedOutReason())

  // Step 1: get a code, copy it, and open GitHub's page in the user's own browser
  // (they're usually signed in to GitHub there already)
  ipcMain.handle('github:start-sign-in', async (event) => {
    if (pending) pending.cancelled = true
    const device = await requestDeviceCode()
    clipboard.writeText(device.user_code)
    pending = {
      device,
      appWindow: BrowserWindow.fromWebContents(event.sender),
      cancelled: false
    }
    await openInBrowser(device.verification_uri)
    return { userCode: device.user_code }
  })

  // Step 2: wait for approval, save the token securely, return the user
  ipcMain.handle('github:finish-sign-in', async () => {
    const session = pending
    try {
      const token = await pollForToken()
      saveToken(token)
      forgetSignedOut()
      announceAccounts('github')
      bringBack(session?.appWindow)
      return await fetchUser(token)
    } finally {
      if (pending === session) pending = null
    }
  })

  ipcMain.handle('github:cancel-sign-in', () => {
    if (pending) pending.cancelled = true
  })

  ipcMain.handle('github:sign-out', () => {
    clearToken()
    forgetSignedOut()
    announceAccounts('github')
  })
}
