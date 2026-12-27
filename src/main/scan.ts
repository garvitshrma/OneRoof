import { ipcMain } from 'electron'
import { existsSync, readFileSync } from 'fs'
import { basename, join } from 'path'
import { isPickedFolder } from './folders'
import { detect as detectBackend } from './render'
import { detectFrontend } from './wiring'
import { findProjectForRepo } from './vercel'
import { findServiceForRepo } from './render'

// Look at a folder once and say what's in it, so oneroof can lay out the right
// blocks by itself. Reads file names and package.json only. For .env files it
// counts key NAMES; values never leave this function.

export type ProjectScan = {
  name: string
  isGitRepo: boolean
  // A website at the top of the folder (what Vercel deploys today)
  website: { framework: string } | null
  // A website found in a subfolder instead (not deployable from here yet)
  websiteElsewhere: string | null
  backend: {
    rootDir: string
    runtime: 'node' | 'python'
    buildCommand: string
    startCommand: string
    framework: string
  } | null
  keyCount: number
  // Not a web project at all (desktop, mobile, game): nothing to host
  appKind: string | null
  // The GitHub repo this folder is already connected to (git remote "origin")
  remote: { owner: string; repo: string } | null
}

// Read .git/config for origin's GitHub address (https or ssh form)
function gitRemote(folder: string): { owner: string; repo: string } | null {
  let config: string
  try {
    config = readFileSync(join(folder, '.git', 'config'), 'utf8')
  } catch {
    return null
  }
  const section = /\[remote "origin"\]([^[]*)/.exec(config)?.[1] ?? ''
  const url = /^\s*url\s*=\s*(.+)$/m.exec(section)?.[1]?.trim() ?? ''
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url)
  return m ? { owner: m[1], repo: m[2] } : null
}

const SERVER_DEPS: Record<string, string> = {
  express: 'Express',
  fastify: 'Fastify',
  koa: 'Koa',
  hono: 'Hono',
  '@hapi/hapi': 'hapi',
  '@nestjs/core': 'NestJS'
}
const SITE_DEPS = [
  'vite',
  'next',
  'nuxt',
  'gatsby',
  'astro',
  '@sveltejs/kit',
  'react-scripts',
  'react',
  'vue',
  'svelte'
]

function readPkg(dir: string): { deps: Record<string, string>; ok: boolean } {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return { deps: { ...pkg.dependencies, ...pkg.devDependencies }, ok: true }
  } catch {
    return { deps: {}, ok: false }
  }
}

function websiteAt(dir: string): { framework: string } | null {
  if (existsSync(join(dir, 'package.json'))) {
    const { deps } = readPkg(dir)
    if (SITE_DEPS.some((d) => d in deps)) {
      const fe = detectFrontend(dir)
      return { framework: fe.framework === 'unknown' ? 'JavaScript site' : fe.framework }
    }
  }
  if (existsSync(join(dir, 'index.html'))) return { framework: 'plain HTML site' }
  return null
}

function serverFramework(dir: string, runtime: 'node' | 'python'): string {
  if (runtime === 'python') {
    if (existsSync(join(dir, 'manage.py'))) return 'Django'
    try {
      const reqs = readFileSync(join(dir, 'requirements.txt'), 'utf8').toLowerCase()
      if (reqs.includes('fastapi')) return 'FastAPI'
      if (reqs.includes('flask')) return 'Flask'
    } catch {
      // fall through
    }
    return 'Python'
  }
  const { deps } = readPkg(dir)
  for (const [dep, label] of Object.entries(SERVER_DEPS)) if (dep in deps) return label
  return 'Node'
}

function findBackend(folder: string, rootIsSite: boolean): ProjectScan['backend'] {
  const found = detectBackend(folder)
  if (!found.runtime) return null
  const dir = found.rootDir ? join(folder, found.rootDir) : folder
  if (!found.rootDir) {
    // Top-level package.json/requirements.txt: is it really a server?
    if (found.runtime === 'node') {
      const { deps } = readPkg(dir)
      const isServer = Object.keys(SERVER_DEPS).some((d) => d in deps)
      if (!isServer || rootIsSite) return null
    } else if (rootIsSite) {
      return null
    }
  }
  return {
    rootDir: found.rootDir,
    runtime: found.runtime,
    buildCommand: found.buildCommand,
    startCommand: found.startCommand,
    framework: serverFramework(dir, found.runtime)
  }
}

function countKeys(folder: string): number {
  const names = new Set<string>()
  for (const file of ['.env', '.env.local', '.env.production', '.env.development']) {
    let text: string
    try {
      text = readFileSync(join(folder, file), 'utf8')
    } catch {
      continue
    }
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)
      if (m) names.add(m[1])
    }
  }
  return names.size
}

// Apps that don't run on a web host, whatever web tools they use inside
function appKindOf(folder: string): string | null {
  const has = (p: string): boolean => existsSync(join(folder, p))
  if (has('pubspec.yaml')) return 'Flutter app'
  if (has('ProjectSettings') && has('Assets')) return 'Unity project'
  if (has('src-tauri')) return 'Tauri desktop app'
  if (has('package.json')) {
    const { deps } = readPkg(folder)
    if ('electron' in deps || 'electron-vite' in deps) return 'Electron desktop app'
    if ('@tauri-apps/api' in deps || '@tauri-apps/cli' in deps) return 'Tauri desktop app'
    if ('react-native' in deps || 'expo' in deps) return 'mobile app'
  }
  return null
}

export function scanProject(folder: string): ProjectScan {
  const appKind = appKindOf(folder)
  if (appKind) {
    return {
      name: basename(folder),
      isGitRepo: existsSync(join(folder, '.git')),
      website: null,
      websiteElsewhere: null,
      backend: null,
      keyCount: countKeys(folder),
      appKind,
      remote: gitRemote(folder)
    }
  }
  const website = websiteAt(folder)
  let websiteElsewhere: string | null = null
  if (!website) {
    for (const sub of ['frontend', 'client', 'web', 'site', 'app']) {
      if (websiteAt(join(folder, sub))) {
        websiteElsewhere = sub
        break
      }
    }
  }
  return {
    name: basename(folder),
    isGitRepo: existsSync(join(folder, '.git')),
    website,
    websiteElsewhere,
    backend: findBackend(folder, !!website),
    keyCount: countKeys(folder),
    appKind: null,
    remote: gitRemote(folder)
  }
}

export function registerScanIpc(): void {
  // What already exists online for this repo, so setup reuses it instead of
  // making duplicates. Not signed in somewhere? That part is simply empty.
  ipcMain.handle('project:find-existing', async (_e, repoFullName: unknown) => {
    if (typeof repoFullName !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repoFullName)) return {}
    const [vercel, render] = await Promise.all([
      findProjectForRepo(repoFullName).catch(() => null),
      findServiceForRepo(repoFullName).catch(() => null)
    ])
    return { vercel, render }
  })

  ipcMain.handle('project:scan', (_e, folderPath: string) => {
    if (!isPickedFolder(folderPath))
      throw new Error('Choose this folder with the folder picker first')
    if (!existsSync(folderPath)) throw new Error("That folder doesn't exist anymore")
    return scanProject(folderPath)
  })
}
