import { app, ipcMain, shell } from 'electron'
import { getToken } from './github'
import { existsSync } from 'fs'
import { release } from 'os'
import { join } from 'path'

// Feedback from inside oneroof. It becomes an issue on oneroof's GitHub repo,
// posted with the person's own GitHub sign-in (so it shows their name and they
// get replies). Not signed in to GitHub: the same issue opens in the browser.
// The details added are versions and which accounts are connected; never keys
// or code.

const REPO = 'garvitshrma/oneroof'

function connected(): string {
  const user = (name: string): boolean => existsSync(join(app.getPath('userData'), name))
  const list = [
    user('github-user.json') && 'GitHub',
    user('vercel-user.json') && 'Vercel',
    user('render-user.json') && 'Render'
  ].filter(Boolean)
  return list.length ? list.join(', ') : 'none yet'
}

export function feedbackUrl(): string {
  const body = [
    '**What happened, or what would you like?**',
    '',
    '',
    '**What did you expect instead?** (for problems)',
    '',
    '',
    '---',
    `oneroof ${app.getVersion()}${app.isPackaged ? '' : ' (from source)'} · Windows ${release()}`,
    `Connected: ${connected()}`
  ].join('\n')
  const q = new URLSearchParams({ title: '', body })
  return `https://github.com/${REPO}/issues/new?${q.toString()}`
}

export type FeedbackRequest = {
  kind: 'problem' | 'idea' | 'love' | 'other'
  title: string
  text: string
  withDetails: boolean
}

const KIND_LABEL = { problem: 'Problem', idea: 'Idea', love: 'Love', other: 'Feedback' } as const

function details(): string {
  return `oneroof ${app.getVersion()}${app.isPackaged ? '' : ' (from source)'} · Windows ${release()} · connected: ${connected()}`
}

async function sendFeedback(req: FeedbackRequest): Promise<{ url: string; number: number }> {
  const kind = req.kind in KIND_LABEL ? req.kind : 'other'
  const title = String(req.title ?? '')
    .trim()
    .slice(0, 120)
  const text = String(req.text ?? '')
    .trim()
    .slice(0, 5000)
  if (!title) throw new Error('Give your feedback a short title')
  const body = [
    text || '_(no details)_',
    '',
    '---',
    `_Sent from inside oneroof._${req.withDetails ? ` ${details()}` : ''}`
  ].join('\n')

  const token = getToken()
  if (!token) {
    // Not signed in to GitHub: open the filled-in issue in the browser instead
    const q = new URLSearchParams({ title: `${KIND_LABEL[kind]}: ${title}`, body })
    const url = `https://github.com/${REPO}/issues/new?${q.toString()}`
    await shell.openExternal(url)
    return { url, number: 0 }
  }

  const res = await fetch(`https://api.github.com/repos/${REPO}/issues`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'oneroof',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ title: `${KIND_LABEL[kind]}: ${title}`, body }),
    signal: AbortSignal.timeout(20_000)
  })
  if (res.status === 401) throw new Error('GitHub no longer accepts your sign-in. Sign in again.')
  if (res.status === 410) throw new Error('Feedback is turned off on GitHub right now.')
  if (!res.ok) throw new Error(`GitHub didn't take the feedback (${res.status}). Try again.`)
  const issue = (await res.json()) as { html_url: string; number: number }
  return { url: issue.html_url, number: issue.number }
}

export function registerFeedbackIpc(): void {
  ipcMain.on('app:feedback', () => void shell.openExternal(feedbackUrl()))
  ipcMain.handle('feedback:send', (_e, req: FeedbackRequest) => sendFeedback(req))
  ipcMain.handle('feedback:details', () => details())
  ipcMain.on('feedback:open-issue', (_e, url: string) => {
    if (typeof url === 'string' && url.startsWith(`https://github.com/${REPO}/issues/`)) {
      void shell.openExternal(url)
    }
  })
}
