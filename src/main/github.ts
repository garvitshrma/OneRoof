import { BrowserWindow, clipboard, ipcMain, safeStorage, app } from 'electron'
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'fs'
import { join } from 'path'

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

function clearToken(): void {
  if (existsSync(tokenFile())) unlinkSync(tokenFile())
}

/** For other main-process modules (e.g. creating repos). */
export function getToken(): string | null {
  return loadToken()
}

// --- GitHub API helpers ---

async function fetchUser(token: string): Promise<GithubUser | null> {
  const res = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'oneroof'
    }
  })
  if (!res.ok) return null
  const u = await res.json()
  return { login: u.login, name: u.name, avatarUrl: u.avatar_url }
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
  loginWindow: BrowserWindow | null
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
  ipcMain.handle('github:get-user', async () => {
    const token = loadToken()
    if (!token) return null
    return fetchUser(token)
  })

  // Step 1: get a code, copy it, and open GitHub's page in a small in-app window
  ipcMain.handle('github:start-sign-in', async (event) => {
    if (pending?.loginWindow && !pending.loginWindow.isDestroyed()) pending.loginWindow.close()

    const device = await requestDeviceCode()
    clipboard.writeText(device.user_code)

    const parent = BrowserWindow.fromWebContents(event.sender) ?? undefined
    const loginWindow = new BrowserWindow({
      width: 520,
      height: 760,
      parent,
      title: 'Sign in to GitHub',
      autoHideMenuBar: true,
      webPreferences: { partition: 'persist:github' } // keeps the GitHub login cookie separate
    })
    loginWindow.loadURL(device.verification_uri)

    pending = { device, loginWindow, cancelled: false }
    loginWindow.on('closed', () => {
      if (pending && pending.loginWindow === loginWindow) pending.loginWindow = null
    })

    return { userCode: device.user_code }
  })

  // Step 2: wait for approval, save the token securely, return the user
  ipcMain.handle('github:finish-sign-in', async () => {
    try {
      const token = await pollForToken()
      saveToken(token)
      return await fetchUser(token)
    } finally {
      if (pending?.loginWindow && !pending.loginWindow.isDestroyed()) pending.loginWindow.close()
      pending = null
    }
  })

  ipcMain.handle('github:cancel-sign-in', () => {
    if (!pending) return
    pending.cancelled = true
    if (pending.loginWindow && !pending.loginWindow.isDestroyed()) pending.loginWindow.close()
  })

  ipcMain.handle('github:sign-out', () => {
    clearToken()
  })
}
