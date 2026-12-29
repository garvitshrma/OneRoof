import { renderApi } from './render'
import { app, ipcMain } from 'electron'
import { createHash } from 'crypto'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { isPickedFolder } from './folders'
import { putVercelEnv, vercelApi } from './vercel'
import { writeJsonAtomic } from './storage'

// Secrets (environment variables): commands that read .env files and keep a
// Vercel project in sync with them.
//
// Data minimisation: secret VALUES never leave this file. The canvas (and any AI)
// only ever receives key names and statuses.

const ENV_FILES = ['.env', '.env.local', '.env.production', '.env.production.local'] // later wins
const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const PUBLIC_PREFIXES = [
  'VITE_',
  'NEXT_PUBLIC_',
  'REACT_APP_',
  'EXPO_PUBLIC_',
  'NUXT_PUBLIC_',
  'PUBLIC_',
  'GATSBY_'
]
const SECRET_HINT = /SECRET|SERVICE_ROLE|PRIVATE|PASSWORD|PASSWD|_TOKEN|ACCESS_KEY/i
const SECRET_VALUE = /^(sk_live_|sk_test_|sk-[A-Za-z0-9]|rk_live_|ghp_|gho_|xox[bp]-|AKIA)/

export type SecretStatus = 'synced' | 'missing' | 'changed' | 'on-vercel' | 'local'
export type SecretInfo = {
  key: string
  isPublic: boolean
  warning?: string
  status: SecretStatus
  file: string
  // On Vercel as a readable Config value, but it should be a write-only Secret
  readableOnVercel?: boolean
}
export type SecretsReport = {
  files: string[]
  keys: SecretInfo[]
  vercelOnly: string[]
  vercelError?: string
}

// --- Reading and writing .env files ---

function parseEnv(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!m) continue
    let value = m[2]
    const quoted = value.match(/^(['"`])([\s\S]*)\1$/)
    if (quoted) value = quoted[2]
    else value = value.replace(/\s+#.*$/, '').trim() // inline comment
    out.set(m[1], value)
  }
  return out
}

function readLocal(folder: string): {
  values: Map<string, string>
  fileOf: Map<string, string>
  files: string[]
} {
  const values = new Map<string, string>()
  const fileOf = new Map<string, string>()
  const files: string[] = []
  for (const name of ENV_FILES) {
    const path = join(folder, name)
    if (!existsSync(path)) continue
    files.push(name)
    for (const [k, v] of parseEnv(readFileSync(path, 'utf8'))) {
      values.set(k, v)
      fileOf.set(k, name)
    }
  }
  return { values, fileOf, files }
}

const quoteIfNeeded = (v: string): string => (/[\s#"'=]/.test(v) ? JSON.stringify(v) : v)

// Change or add one key, keeping every other line (and comment) exactly as it was
function writeKey(folder: string, key: string, value: string | null): void {
  const { fileOf, files } = readLocal(folder)
  const target = fileOf.get(key) ?? (files.includes('.env.local') ? '.env.local' : '.env')
  const path = join(folder, target)
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text ? text.split(/\r?\n/) : []
  const re = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`)
  const idx = lines.findIndex((l) => re.test(l))
  if (value === null) {
    if (idx >= 0) lines.splice(idx, 1)
  } else if (idx >= 0) {
    lines[idx] = `${key}=${quoteIfNeeded(value)}`
  } else {
    if (lines.length && lines[lines.length - 1] === '') lines.pop()
    lines.push(`${key}=${quoteIfNeeded(value)}`, '')
  }
  writeFileSync(path, lines.join(eol))
}

// --- Is this key safe to expose? ---

function classify(key: string, value: string): { isPublic: boolean; warning?: string } {
  const isPublic = PUBLIC_PREFIXES.some((p) => key.startsWith(p))
  if (isPublic && (SECRET_HINT.test(key) || SECRET_VALUE.test(value))) {
    return {
      isPublic,
      warning: `Anyone visiting your site can read this. If it's a secret, remove the ${PUBLIC_PREFIXES.find((p) => key.startsWith(p))} prefix and use it only in server code.`
    }
  }
  return { isPublic }
}

// --- Fingerprints: remember WHAT we uploaded without storing the value itself ---

const fingerprintFile = (): string => join(app.getPath('userData'), 'secret-fingerprints.json')
type Fingerprints = Record<string, Record<string, string>> // projectId -> key -> sha256

function loadFingerprints(): Fingerprints {
  try {
    return JSON.parse(readFileSync(fingerprintFile(), 'utf8'))
  } catch {
    return {}
  }
}
const sha256 = (v: string): string => createHash('sha256').update(v).digest('hex')

// --- Vercel side ---

type VercelEnv = { id: string; key: string; type?: string; target?: string[] | string }

// Public keys end up in the browser anyway, so they stay readable (Config).
// Everything else is stored write-only (Secret): nobody can read it back, not even us.
const isPublicKey = (key: string): boolean => PUBLIC_PREFIXES.some((p) => key.startsWith(p))
const isStoredAsSecret = (env: VercelEnv): boolean => env.type === 'sensitive'

// ───────────── Render targets ─────────────
// The Secrets block can sync to a Render service too. Its id starts with "srv-".
const isRender = (targetId: string): boolean => targetId.startsWith('srv-')

async function listRenderKeys(serviceId: string): Promise<string[]> {
  const rows = await renderApi<Array<{ envVar: { key: string } }>>(
    `/services/${encodeURIComponent(serviceId)}/env-vars?limit=100`
  )
  return rows.map((r) => r.envVar.key)
}

async function listVercelEnv(projectId: string): Promise<VercelEnv[]> {
  const res = await vercelApi<{ envs?: VercelEnv[] }>(`/v10/projects/${projectId}/env`)
  return res.envs ?? []
}

// --- Commands ---

export async function scanSecrets(folder: string, projectId?: string): Promise<SecretsReport> {
  const { values, fileOf, files } = readLocal(folder)
  const keys: SecretInfo[] = [...values].map(([key, value]) => ({
    key,
    ...classify(key, value),
    status: 'local' as SecretStatus,
    file: fileOf.get(key) ?? '.env'
  }))
  const report: SecretsReport = { files, keys, vercelOnly: [] }
  if (!projectId) return report

  try {
    let remoteKeys: Set<string>
    if (isRender(projectId)) {
      remoteKeys = new Set(await listRenderKeys(projectId))
    } else {
      const remote = await listVercelEnv(projectId)
      remoteKeys = new Set(remote.map((e) => e.key))
      for (const info of keys) {
        info.readableOnVercel =
          !info.isPublic && remote.some((e) => e.key === info.key && !isStoredAsSecret(e))
      }
    }
    const prints = loadFingerprints()[projectId] ?? {}
    for (const info of keys) {
      if (!remoteKeys.has(info.key)) info.status = 'missing'
      else if (!prints[info.key])
        info.status = 'on-vercel' // set elsewhere; we can't compare it
      else
        info.status = prints[info.key] === sha256(values.get(info.key) ?? '') ? 'synced' : 'changed'
    }
    report.vercelOnly = [...remoteKeys].filter((k) => !values.has(k)).sort()
  } catch (err) {
    report.vercelError =
      err instanceof Error
        ? err.message
        : `Could not read ${isRender(projectId) ? 'Render' : 'Vercel'}`
  }
  return report
}

export async function syncSecrets(
  folder: string,
  projectId: string,
  onlyKeys?: string[]
): Promise<number> {
  const { values } = readLocal(folder)
  const all = loadFingerprints()
  const prints = (all[projectId] ??= {})
  let count = 0

  if (isRender(projectId)) {
    // Render keeps one value per key; PUT adds or replaces it
    for (const [key, value] of values) {
      if (onlyKeys && !onlyKeys.includes(key)) continue
      await renderApi(
        `/services/${encodeURIComponent(projectId)}/env-vars/${encodeURIComponent(key)}`,
        { method: 'PUT', body: { value } }
      )
      prints[key] = sha256(value)
      count++
    }
    writeJsonAtomic(fingerprintFile(), all)
    return count
  }

  const remote = await listVercelEnv(projectId)
  for (const [key, value] of values) {
    if (onlyKeys && !onlyKeys.includes(key)) continue
    const wantSecret = !isPublicKey(key)

    // Vercel can't switch a variable between Config and Secret in place,
    // so a key stored the wrong way is deleted and created again.
    const kept: VercelEnv[] = []
    for (const env of remote.filter((e) => e.key === key)) {
      if (isStoredAsSecret(env) !== wantSecret) {
        await vercelApi(`/v9/projects/${projectId}/env/${env.id}`, { method: 'DELETE' })
      } else kept.push(env)
    }

    await putVercelEnv(
      projectId,
      {
        key,
        value,
        type: wantSecret ? 'sensitive' : 'encrypted',
        visibility: wantSecret ? 'secret' : 'config',
        target: ['production', 'preview', 'development']
      },
      kept
    )
    prints[key] = sha256(value)
    count++
  }
  writeJsonAtomic(fingerprintFile(), all)
  return count
}

export function setSecret(folder: string, key: string, value: string): void {
  if (!KEY_NAME.test(key))
    throw new Error('Key names can use letters, numbers and _ and must not start with a number')
  writeKey(folder, key, value)
}

export async function removeSecret(
  folder: string | null,
  key: string,
  where: { local: boolean; vercelProjectId?: string }
): Promise<void> {
  if (where.local && folder) writeKey(folder, key, null)
  if (where.vercelProjectId && isRender(where.vercelProjectId)) {
    await renderApi(
      `/services/${encodeURIComponent(where.vercelProjectId)}/env-vars/${encodeURIComponent(key)}`,
      { method: 'DELETE' }
    )
    const all = loadFingerprints()
    delete all[where.vercelProjectId]?.[key]
    writeJsonAtomic(fingerprintFile(), all)
  } else if (where.vercelProjectId) {
    const remote = await listVercelEnv(where.vercelProjectId)
    for (const env of remote.filter((e) => e.key === key)) {
      await vercelApi(`/v9/projects/${where.vercelProjectId}/env/${env.id}`, { method: 'DELETE' })
    }
    const all = loadFingerprints()
    delete all[where.vercelProjectId]?.[key]
    writeJsonAtomic(fingerprintFile(), all)
  }
}

// --- IPC (the canvas talks to the commands through here) ---

function allowed(folder: string | null): void {
  if (folder && !isPickedFolder(folder))
    throw new Error('Please choose this folder again in the Code block')
}

export function registerSecretsIpc(): void {
  ipcMain.handle('secrets:scan', (_e, folder: string, projectId?: string) => {
    allowed(folder)
    return scanSecrets(folder, projectId)
  })
  ipcMain.handle('secrets:sync', (_e, folder: string, projectId: string, keys?: string[]) => {
    allowed(folder)
    return syncSecrets(folder, projectId, keys)
  })
  ipcMain.handle('secrets:set', (_e, folder: string, key: string, value: string) => {
    allowed(folder)
    setSecret(folder, key, value)
  })
  ipcMain.handle(
    'secrets:remove',
    (
      _e,
      folder: string | null,
      key: string,
      where: { local: boolean; vercelProjectId?: string }
    ) => {
      allowed(folder)
      return removeSecret(folder, key, where)
    }
  )
}
