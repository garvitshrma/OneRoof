import { app, ipcMain } from 'electron'
import { existsSync, readFileSync } from 'fs'
import { join, resolve } from 'path'
import { writeJsonAtomic } from './storage'

// Least privilege: main only works on folders the user picked in the system dialog.
// This list is written ONLY by main, so the renderer can't sneak other paths in,
// and it's saved to disk so saved canvases keep working after a restart.

const listFile = (): string => join(app.getPath('userData'), 'picked-folders.json')

let pickedFolders: Set<string> | null = null

function load(): Set<string> {
  if (pickedFolders) return pickedFolders
  try {
    pickedFolders = new Set(JSON.parse(readFileSync(listFile(), 'utf8')) as string[])
  } catch {
    pickedFolders = new Set()
  }
  return pickedFolders
}

export function rememberPickedFolder(folderPath: string): void {
  const folders = load()
  folders.add(resolve(folderPath))
  writeJsonAtomic(listFile(), [...folders])
}

export function isPickedFolder(folderPath: string): boolean {
  return load().has(resolve(folderPath))
}

export function registerFolderIpc(): void {
  // Fresh, live facts about a folder (never trusted from the saved canvas)
  ipcMain.handle('folder:info', (_event, folderPath: string) => {
    if (!isPickedFolder(folderPath)) return { exists: false, isGitRepo: false, allowed: false }
    const exists = existsSync(folderPath)
    return { exists, isGitRepo: exists && existsSync(join(folderPath, '.git')), allowed: true }
  })
}
