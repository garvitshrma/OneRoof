import { app, ipcMain } from 'electron'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { writeJsonAtomic } from './storage'

// Bump this whenever the saved format changes, and add an upgrade step in load()
const CURRENT_VERSION = 1

export type SavedCanvas = {
  version: number
  nodes: unknown[]
  edges: unknown[]
  viewport?: { x: number; y: number; zoom: number }
}

// One canvas for now; later each canvas gets its own file in this folder
const canvasFile = (): string => join(app.getPath('userData'), 'canvases', 'default.json')

function isValid(value: unknown): value is SavedCanvas {
  const c = value as SavedCanvas
  return !!c && typeof c.version === 'number' && Array.isArray(c.nodes) && Array.isArray(c.edges)
}

function save(canvas: unknown): void {
  if (!isValid(canvas)) return // never overwrite a good save with garbage
  writeJsonAtomic(canvasFile(), { ...canvas, version: CURRENT_VERSION })
}

export function registerCanvasIpc(): void {
  ipcMain.handle('canvas:load', () => {
    if (!existsSync(canvasFile())) return null
    try {
      const data = JSON.parse(readFileSync(canvasFile(), 'utf8'))
      if (!isValid(data) || data.version > CURRENT_VERSION) return null
      return data
    } catch {
      return null // unreadable file: start fresh rather than crash
    }
  })

  ipcMain.handle('canvas:save', (_event, canvas: unknown) => save(canvas))

  // Fire-and-forget version used while the window is closing
  ipcMain.on('canvas:save-now', (_event, canvas: unknown) => save(canvas))
}
