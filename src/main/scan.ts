import { ipcMain } from 'electron'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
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
  // The website, at the top of the folder or in a folder of its own
  // (rootDir: like "frontend" or "bitefy-frontend"; "" for the top)
  website: { framework: string; rootDir: string } | null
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

// Folders a project keeps its own parts in, never a website or backend of its own
const NOT_A_PART =
  /^(\..*|node_modules|venv|env|dist|build|out|staticfiles|static|media|__pycache__|coverage|public|assets|docs|tests?|migrations|freeze)$/i

// First-level folders worth a look, likeliest first
function subfolders(folder: string, likely: RegExp): string[] {
  let names: string[]
  try {
    names = readdirSync(folder).filter((n) => {
      if (NOT_A_PART.test(n)) return false
      try {
        return statSync(join(folder, n)).isDirectory()
      } catch {
        return false
      }
    })
  } catch {
    return []
  }
  return names.sort((a, b) => Number(likely.test(b)) - Number(likely.test(a)))
}

// The website: at the top, or in a folder of its own (frontend, client,
// bitefy-frontend, web…)
export function findWebsite(folder: string): { framework: string; rootDir: string } | null {
  const top = websiteAt(folder)
  if (top && !isBackendDir(folder)) return { ...top, rootDir: '' }
  for (const sub of subfolders(folder, /front|client|web|site|ui|app/i)) {
    const dir = join(folder, sub)
    if (isBackendDir(dir)) continue
    // A folder with only an index.html deep inside a backend is a template, not a site
    const found = websiteAt(dir)
    if (found && (found.framework !== 'plain HTML site' || /front|client|web|site/i.test(sub)))
      return { ...found, rootDir: sub }
  }
  return top ? { ...top, rootDir: '' } : null
}

// Django, Flask, FastAPI or a Node server lives here
function isBackendDir(dir: string): boolean {
  const has = (p: string): boolean => existsSync(join(dir, p))
  if (has('manage.py')) return true
  if (has('requirements.txt') || has('pyproject.toml')) {
    // A Python project with a web framework
    try {
      // (requirements.txt saved as UTF-16 by PowerShell still reads: drop the zero bytes)
      const reqBytes = has('requirements.txt') ? readFileSync(join(dir, 'requirements.txt')) : null
      const reqs = (
        (reqBytes ? Buffer.from(reqBytes.filter((b) => b !== 0)).toString('utf8') : '') +
        (has('pyproject.toml') ? readFileSync(join(dir, 'pyproject.toml'), 'utf8') : '')
      ).toLowerCase()
      if (/django|flask|fastapi|starlette|gunicorn|uvicorn/.test(reqs)) return true
    } catch {
      /* fall through */
    }
  }
  if (has('package.json')) {
    const { deps } = readPkg(dir)
    if (
      Object.keys(SERVER_DEPS).some((d) => d in deps) &&
      !SITE_DEPS.slice(0, 7).some((d) => d in deps)
    )
      return true
  }
  return false
}

// Django: the folder with wsgi.py names the start command (gunicorn mysite.wsgi).
// A Procfile's "web:" line wins, even one saved as UTF-16 by PowerShell.
function pythonStart(dir: string): string | null {
  try {
    const raw = readFileSync(join(dir, 'Procfile'))
    const text = Buffer.from(raw.filter((b) => b !== 0))
      .toString('utf8')
      .replace(/^[\uFEFF\uFFFD]+/u, '')
    const m = /^\s*web:\s*(.+)$/m.exec(text)
    if (m) return m[1].trim()
  } catch {
    /* no Procfile */
  }
  if (existsSync(join(dir, 'manage.py'))) {
    for (const sub of subfolders(dir, /backend|config|core|project|site/i)) {
      if (existsSync(join(dir, sub, 'wsgi.py'))) return `gunicorn ${sub}.wsgi`
    }
  }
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

export function findBackend(folder: string, websiteDir: string | null): ProjectScan['backend'] {
  // Where it could be: the top, then folders like backend/server/api/bitefy-backend
  const places = ['', ...subfolders(folder, /back|server|api/i)].filter(
    (sub) => sub !== websiteDir || sub === ''
  )
  for (const sub of places) {
    const dir = sub ? join(folder, sub) : folder
    if (sub === '' && websiteDir === '' && !isBackendDir(dir)) continue // the top is the website
    if (!isBackendDir(dir)) continue
    const has = (p: string): boolean => existsSync(join(dir, p))
    if (has('manage.py') || has('requirements.txt') || has('pyproject.toml')) {
      const django = has('manage.py')
      return {
        rootDir: sub,
        runtime: 'python',
        buildCommand: has('requirements.txt') ? 'pip install -r requirements.txt' : 'pip install .',
        startCommand:
          pythonStart(dir) ?? (django ? 'gunicorn <your_project>.wsgi' : 'gunicorn app:app'),
        framework: serverFramework(dir, 'python')
      }
    }
    let start = 'node server.js'
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
      if (pkg.scripts?.start) start = 'npm start'
    } catch {
      /* keep the default */
    }
    return {
      rootDir: sub,
      runtime: 'node',
      buildCommand: 'npm install',
      startCommand: start,
      framework: serverFramework(dir, 'node')
    }
  }
  // The old rule as a last resort (backend/, server/, api/ with any package.json)
  const found = detectBackend(folder)
  if (!found.runtime || !found.rootDir) return null
  return {
    rootDir: found.rootDir,
    runtime: found.runtime,
    buildCommand: found.buildCommand,
    startCommand: found.startCommand,
    framework: serverFramework(join(folder, found.rootDir), found.runtime)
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
  const website = findWebsite(folder)
  const websiteElsewhere: string | null = null // websites in folders deploy now
  return {
    name: basename(folder),
    isGitRepo: existsSync(join(folder, '.git')),
    website,
    websiteElsewhere,
    backend: findBackend(folder, website ? website.rootDir : null),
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
