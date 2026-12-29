import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { getToken } from './github'

// Talks to the oneroof server (the folder server/ in this repo), which writes
// commit notes for people who have no AI key of their own.
//
// The GitHub token is sent once, to get a "oneroof pass". After that only the
// pass is sent. The pass is kept encrypted, like every other sign-in.

// The deployed server. ONEROOF_SERVER_URL overrides it
// (handy for `wrangler dev` on this computer).
const SERVER_URL = 'https://oneroof-api.oneroof.workers.dev'

function serverUrl(): string | null {
  const url = process.env.ONEROOF_SERVER_URL || SERVER_URL
  return url ? url.replace(/\/+$/, '') : null
}

const passFile = (): string => join(app.getPath('userData'), 'oneroof-pass.bin')

function loadPass(): { pass: string; expiresAt: number } | null {
  try {
    const p = JSON.parse(safeStorage.decryptString(readFileSync(passFile())))
    return p.expiresAt > Date.now() + 60_000 ? p : null
  } catch {
    return null
  }
}

function forgetPass(): void {
  if (existsSync(passFile())) unlinkSync(passFile())
}

// The server's own words for a person, kept for the "why" line in oneroof
export class ServerSaid extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message)
  }
}

async function post(path: string, body: unknown, pass?: string): Promise<unknown> {
  const url = serverUrl()
  if (!url) throw new ServerSaid('not-set-up', 'The oneroof server is not set up yet')
  const res = await fetch(`${url}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': `oneroof/${app.getVersion()}`,
      ...(pass ? { Authorization: `Bearer ${pass}` } : {})
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000) // the server tries up to two models, 12s each
  })
  const data = (await res.json().catch(() => ({}))) as {
    error?: string
    message?: string
  }
  if (!res.ok) {
    throw new ServerSaid(
      data.error ?? 'server-error',
      data.message ?? `The oneroof server answered ${res.status}`
    )
  }
  return data
}

async function getPass(): Promise<string> {
  const saved = loadPass()
  if (saved) return saved.pass
  const githubToken = getToken()
  if (!githubToken) throw new ServerSaid('signed-out', 'Sign in to GitHub to get free notes')
  const p = (await post('/v1/pass', { githubToken })) as { pass: string; expiresAt: number }
  if (safeStorage.isEncryptionAvailable()) {
    writeFileSync(passFile(), safeStorage.encryptString(JSON.stringify(p)))
  }
  return p.pass
}

// A commit note from the oneroof server. Throws ServerSaid with words for a person.
export async function serverCommitNote(summary: string): Promise<string> {
  summary = summary.slice(0, 7000) // the most the server accepts
  let pass = await getPass()
  try {
    return ((await post('/v1/commit-note', { summary }, pass)) as { note: string }).note
  } catch (err) {
    // An old or broken pass: get a fresh one once and try again
    if (err instanceof ServerSaid && err.code === 'pass-invalid') {
      forgetPass()
      pass = await getPass()
      return ((await post('/v1/commit-note', { summary }, pass)) as { note: string }).note
    }
    throw err
  }
}

export function hasServer(): boolean {
  return serverUrl() !== null
}
