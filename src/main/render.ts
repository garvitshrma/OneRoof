import { app, BrowserWindow, clipboard, ipcMain, safeStorage, shell } from 'electron'
import { existsSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { isPickedFolder } from './folders'
import { bringBack, openInBrowser } from './browser-sign-in'
import { announceAccounts, cachedAccount } from './accounts'

// Render (backends). Signed in with an API key the user creates in Render's
// dashboard, stored encrypted here and never sent to the canvas.
//
// Render's API can't create FREE services, so new backends go through a
// Blueprint: oneroof writes render.yaml (plan: free) into the repo, the user
// approves it once in Render's page, and oneroof manages everything after.

const API = 'https://api.render.com/v1'
const keyFile = (): string => join(app.getPath('userData'), 'render-key.bin')

function readKey(): string | null {
  if (!existsSync(keyFile())) return null
  try {
    return safeStorage.decryptString(readFileSync(keyFile()))
  } catch {
    return null
  }
}

export async function renderApi<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown; key?: string } = {}
): Promise<T> {
  const key = init.key ?? readKey()
  if (!key) throw new Error('Sign in to Render first')
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined
  })
  const text = await res.text()
  let json: unknown = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    // not JSON
  }
  if (!res.ok) {
    if (res.status === 401) throw new Error('Render rejected the API key. Sign in again.')
    const msg = (json as { message?: string } | null)?.message
    throw new Error(msg ? `Render: ${msg}` : `Render answered ${res.status}`)
  }
  return json as T
}

// ───────────── Types we read from Render ─────────────

type Owner = { id: string; name: string; email?: string; type: string }
type Service = {
  id: string
  name: string
  type: string
  createdAt?: string
  repo?: string
  branch?: string
  rootDir?: string
  dashboardUrl?: string
  serviceDetails?: { url?: string; plan?: string }
}
type Deploy = {
  id: string
  status: string
  createdAt: string
  finishedAt?: string
  commit?: { id?: string; message?: string }
}

const slimService = (s: Service): Record<string, unknown> => ({
  id: s.id,
  name: s.name,
  type: s.type,
  repo: s.repo ?? null,
  rootDir: s.rootDir ?? '',
  url: s.serviceDetails?.url ?? null,
  plan: s.serviceDetails?.plan ?? null,
  dashboardUrl: s.dashboardUrl ?? null
})

async function listServices(): Promise<Service[]> {
  const rows = await renderApi<Array<{ service: Service }>>('/services?limit=100')
  return rows.map((r) => r.service).filter((s) => s.type === 'web_service')
}

// The web service already deploying a repo, if any (oldest first)
export async function findServiceForRepo(
  repoFullName: string
): Promise<{ id: string; name: string; url: string | null } | null> {
  if (!readKey()) return null
  const want = repoFullName.toLowerCase().replace(/\.git$/, '')
  const match = (await listServices())
    .filter((s) => {
      const r = (s.repo ?? '')
        .toLowerCase()
        .replace(/\.git$/, '')
        .replace(/\/+$/, '')
      return r.endsWith(`/${want}`) || r === want
    })
    .sort((a, b) => Date.parse(a.createdAt ?? '') - Date.parse(b.createdAt ?? ''))[0]
  return match ? { id: match.id, name: match.name, url: match.serviceDetails?.url ?? null } : null
}

// The latest deploy of a service (its status, when, and which commit)
export async function latestRenderDeploy(serviceId: string): Promise<{
  id: string
  status: string
  createdAt: number
  commitMessage: string | null
  commitSha: string | null
} | null> {
  const rows = await renderApi<Array<{ deploy: Deploy }>>(
    `/services/${encodeURIComponent(serviceId)}/deploys?limit=1`
  )
  const d = rows[0]?.deploy
  if (!d) return null
  return {
    id: d.id,
    status: d.status,
    createdAt: Date.parse(d.createdAt),
    commitMessage: d.commit?.message?.split('\n')[0] ?? null,
    commitSha: d.commit?.id ?? null
  }
}

// Put the deploy before the live one back. Render keeps auto-deploying, so
// the next save goes live as usual.
export async function rollbackRender(
  serviceId: string
): Promise<{ createdAt: number; commitMessage: string | null }> {
  const rows = await renderApi<Array<{ deploy: Deploy }>>(
    `/services/${encodeURIComponent(serviceId)}/deploys?limit=20`
  )
  const deploys = rows.map((r) => r.deploy)
  const liveAt = deploys.findIndex((d) => d.status === 'live')
  const prev =
    liveAt >= 0 ? deploys.slice(liveAt + 1).find((d) => d.status === 'deactivated') : undefined
  if (!prev) throw new Error('There is no earlier working version of this backend to go back to')
  await renderApi(`/services/${encodeURIComponent(serviceId)}/rollback`, {
    method: 'POST',
    body: { deployId: prev.id }
  })
  return {
    createdAt: Date.parse(prev.createdAt),
    commitMessage: prev.commit?.message?.split('\n')[0] ?? null
  }
}

// ───────────── Blueprint (render.yaml) ─────────────

type BlueprintInput = {
  folderPath: string
  name: string
  rootDir: string
  runtime: 'node' | 'python'
  buildCommand: string
  startCommand: string
}

// Quote a YAML value safely (render.yaml is tiny, so we write it by hand)
const q = (v: string): string => JSON.stringify(v)

function blueprint(i: BlueprintInput): string {
  const lines = [
    '# Created by oneroof: describes your backend for Render.',
    "# plan: free keeps it on Render's free instance type.",
    'services:',
    '  - type: web',
    `    name: ${q(i.name)}`,
    `    runtime: ${i.runtime}`,
    '    plan: free',
    ...(i.rootDir ? [`    rootDir: ${q(i.rootDir)}`] : []),
    `    buildCommand: ${q(i.buildCommand)}`,
    `    startCommand: ${q(i.startCommand)}`,
    '    autoDeploy: true',
    ''
  ]
  return lines.join('\n')
}

// Guess the runtime and commands from the files in the backend folder
export function detect(folderPath: string): {
  rootDir: string
  runtime: 'node' | 'python' | null
  buildCommand: string
  startCommand: string
} {
  for (const rootDir of ['backend', 'server', 'api', '']) {
    const dir = rootDir ? join(folderPath, rootDir) : folderPath
    if (existsSync(join(dir, 'package.json'))) {
      let start = 'node server.js'
      try {
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
        if (pkg.scripts?.start) start = 'npm start'
      } catch {
        // keep the default
      }
      return { rootDir, runtime: 'node', buildCommand: 'npm install', startCommand: start }
    }
    if (existsSync(join(dir, 'requirements.txt'))) {
      const django = existsSync(join(dir, 'manage.py'))
      return {
        rootDir,
        runtime: 'python',
        buildCommand: 'pip install -r requirements.txt',
        startCommand: django ? 'gunicorn <your_project>.wsgi' : 'gunicorn app:app'
      }
    }
  }
  return { rootDir: '', runtime: null, buildCommand: '', startCommand: '' }
}

function allowed(folderPath: string): void {
  if (!isPickedFolder(folderPath))
    throw new Error('Please choose this folder again in the Code block')
}

// ───────────── IPC ─────────────

// --- Render key: save, and pick up from the clipboard ---

const renderUserFile = (): string => join(app.getPath('userData'), 'render-user.json')

const RENDER_KEY = /^rnd_[A-Za-z0-9]{16,}$/

async function saveKey(key: string): Promise<{ name: string; ownerId?: string }> {
  const clean = key.trim()
  if (!clean) throw new Error('Paste your Render API key first')
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('This computer cannot store the key securely')
  }
  const rows = await renderApi<Array<{ owner: Owner }>>('/owners?limit=20', { key: clean })
  writeFileSync(keyFile(), safeStorage.encryptString(clean))
  const owner = rows[0]?.owner
  return { name: owner?.name || owner?.email || 'Render', ownerId: owner?.id }
}

let watching: { stop: () => void } | null = null
function stopWatching(): void {
  watching?.stop()
  watching = null
}

function watchClipboardForKey(
  win: BrowserWindow | null
): Promise<{ name: string; ownerId?: string } | null> {
  stopWatching()
  const read = async (): Promise<string> => (await clipboard.readText().catch(() => '')).trim()
  return new Promise((resolve) => {
    let busy = true
    let before = ''
    read().then((t) => {
      before = t // ignore whatever was already copied
      busy = false
    })
    const timer = setInterval(async () => {
      if (busy) return
      busy = true
      const text = await read()
      if (text === before || !RENDER_KEY.test(text)) {
        busy = false
        return
      }
      try {
        const account = await saveKey(text)
        // Don't leave the key sitting on the clipboard
        if ((await read()) === text) clipboard.clear()
        finish(account)
        bringBack(win)
      } catch {
        before = text // Render refused this one: don't keep retrying it
        busy = false
      }
    }, 800)
    const timeout = setTimeout(() => finish(null), 10 * 60_000)
    function finish(v: { name: string; ownerId?: string } | null): void {
      clearInterval(timer)
      clearTimeout(timeout)
      if (watching?.stop === stop) watching = null
      resolve(v)
    }
    const stop = (): void => finish(null)
    watching = { stop }
  })
}

export function registerRenderIpc(): void {
  ipcMain.handle('render:get-user', () => cachedAccount('render', renderUser))

  async function renderUser(): Promise<{ name: string; ownerId?: string } | null> {
    if (!readKey()) return null
    try {
      const rows = await renderApi<Array<{ owner: Owner }>>('/owners?limit=20')
      const owner = rows[0]?.owner
      const user = owner ? { name: owner.name || owner.email || 'Render', ownerId: owner.id } : null
      if (user) writeFileSync(renderUserFile(), JSON.stringify(user))
      return user
    } catch (err) {
      // Only a rejected key means signed out; a network hiccup keeps the last account
      if (/rejected the API key/i.test(String((err as Error)?.message))) return null
      try {
        return JSON.parse(readFileSync(renderUserFile(), 'utf8')) as {
          name: string
          ownerId?: string
        }
      } catch {
        return null
      }
    }
  }

  // Checks the key with Render before saving it
  ipcMain.handle('render:set-key', async (_e, key: string) => {
    stopWatching()
    const user = await saveKey(String(key))
    announceAccounts('render')
    return user
  })

  ipcMain.handle('render:sign-out', () => {
    rmSync(renderUserFile(), { force: true })
    if (existsSync(keyFile())) unlinkSync(keyFile())
    announceAccounts('render')
  })

  ipcMain.handle('render:list-services', async () => (await listServices()).map(slimService))

  ipcMain.handle('render:get-service', async (_e, serviceId: string) =>
    slimService(await renderApi<Service>(`/services/${encodeURIComponent(serviceId)}`))
  )

  // After the Blueprint is applied: find the new service by its name
  ipcMain.handle('render:find-service', async (_e, name: string) => {
    const match = (await listServices()).find((s) => s.name === name)
    return match ? slimService(match) : null
  })

  ipcMain.handle('render:latest-deploy', (_e, serviceId: string) => latestRenderDeploy(serviceId))
  ipcMain.handle('render:rollback', (_e, serviceId: string) => rollbackRender(serviceId))

  ipcMain.handle('render:deploy', async (_e, serviceId: string) => {
    const d = await renderApi<Deploy>(`/services/${encodeURIComponent(serviceId)}/deploys`, {
      method: 'POST',
      body: {}
    })
    return { id: d?.id ?? null }
  })

  ipcMain.handle('render:find-for-repo', (_e, repoFullName: string) =>
    findServiceForRepo(String(repoFullName)).catch(() => null)
  )

  ipcMain.handle('render:detect', (_e, folderPath: string) => {
    allowed(folderPath)
    return detect(folderPath)
  })

  ipcMain.handle('render:write-blueprint', (_e, input: BlueprintInput) => {
    allowed(input.folderPath)
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/i.test(input.name)) {
      throw new Error('Use letters, numbers and - for the service name')
    }
    if (input.rootDir.includes('..'))
      throw new Error('The backend folder must be inside the project')
    if (input.runtime !== 'node' && input.runtime !== 'python') {
      throw new Error('Choose Node or Python')
    }
    if (!input.buildCommand.trim() || !input.startCommand.trim()) {
      throw new Error('Fill in the build and start commands')
    }
    writeFileSync(join(input.folderPath, 'render.yaml'), blueprint(input))
  })

  // Render's page to approve the Blueprint, in the user's own browser (where
  // they're usually signed in already). oneroof notices the new service by
  // checking the API, so nothing here waits for the browser.
  ipcMain.handle('render:open-blueprint', async (_e, repoUrl: string) => {
    if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repoUrl)) {
      throw new Error('This needs a GitHub repo link')
    }
    await shell.openExternal(
      `https://dashboard.render.com/blueprint/new?repo=${encodeURIComponent(repoUrl)}`
    )
  })

  // "Get an API key": open Render's key page in the user's browser (they're
  // usually signed in there), then watch the clipboard for a Render key, so
  // copying it is enough. Resolves with the account once a key is saved, or
  // null if they never copied one (they can still paste it by hand).
  ipcMain.handle('render:open-keys', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    await openInBrowser('https://dashboard.render.com/u/settings#api-keys')
    const user = await watchClipboardForKey(win)
    if (user) announceAccounts('render')
    return user
  })
  ipcMain.handle('render:stop-watching', () => stopWatching())
}
