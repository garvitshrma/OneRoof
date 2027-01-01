import { app, ipcMain } from 'electron'
import { randomUUID } from 'crypto'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

// A daily "hello" to the oneroof server, so oneroof knows how many people use
// it: once a day per computer, a random number made on this computer and the
// app's version. Nothing else: no name, no GitHub account, no projects, no
// files. Off with one switch in Settings → General.

const SERVER_URL = 'https://oneroof-api.oneroof.workers.dev'
const helloFile = (): string => join(app.getPath('userData'), 'hello.json')

type Hello = { install: string; on: boolean; lastDay?: string }

function read(): Hello {
  try {
    const h = JSON.parse(readFileSync(helloFile(), 'utf8')) as Partial<Hello>
    if (typeof h.install === 'string' && /^[0-9a-f-]{36}$/.test(h.install))
      return { install: h.install, on: h.on !== false, lastDay: h.lastDay }
  } catch {
    // first start, or an unreadable file: start again with a new random number
  }
  const fresh = { install: randomUUID(), on: true }
  save(fresh)
  return fresh
}

function save(h: Hello): void {
  try {
    writeFileSync(helloFile(), JSON.stringify(h))
  } catch {
    // only the count misses a day
  }
}

const today = (): string => new Date().toISOString().slice(0, 10) // the server counts days in UTC

async function sayHello(): Promise<void> {
  const h = read()
  if (!h.on || h.lastDay === today() || !app.isPackaged) return // the development copy doesn't count
  const url = (process.env.ONEROOF_SERVER_URL || SERVER_URL).replace(/\/+$/, '')
  try {
    const res = await fetch(`${url}/v1/hello`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ install: h.install, version: app.getVersion() }),
      signal: AbortSignal.timeout(10_000)
    })
    if (res.ok) save({ ...read(), lastDay: today() })
  } catch {
    // offline or the server is down: try again next time oneroof starts
  }
}

export function setupHello(): void {
  // A little after start, so it never slows oneroof down; again each day it stays open
  setTimeout(() => void sayHello(), 15_000)
  setInterval(() => void sayHello(), 6 * 60 * 60_000).unref?.()

  ipcMain.handle('hello:get', () => read().on)
  ipcMain.handle('hello:set', (_e, on: unknown) => {
    save({ ...read(), on: on === true })
    return read().on
  })
}
