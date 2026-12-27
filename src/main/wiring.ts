import { ipcMain } from 'electron'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { isPickedFolder } from './folders'
import { writeJsonAtomic } from './storage'
import { vercelApi } from './vercel'

// Wiring a frontend (Vercel) to a backend (Render). Two ways:
//  env   -> set VITE_API_URL (or the framework's prefix) on Vercel. Needs a build step.
//  proxy -> a vercel.json rewrite: /api/* on the site goes to the backend.
//           Works for any site, even plain HTML, and avoids CORS.

const PROXY_SOURCE = '/api/:path*'

type Frontend = { mode: 'env' | 'proxy'; envKey: string | null; framework: string }

// Which framework is the frontend? Decides the env var's public prefix.
export function detectFrontend(folderPath: string): Frontend {
  const pkgFile = join(folderPath, 'package.json')
  if (!existsSync(pkgFile)) return { mode: 'proxy', envKey: null, framework: 'static site' }
  let deps: Record<string, string> = {}
  try {
    const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
    deps = { ...pkg.dependencies, ...pkg.devDependencies }
  } catch {
    return { mode: 'proxy', envKey: null, framework: 'unknown' }
  }
  const has = (name: string): boolean => name in deps
  if (has('next')) return { mode: 'env', envKey: 'NEXT_PUBLIC_API_URL', framework: 'Next.js' }
  if (has('nuxt')) return { mode: 'env', envKey: 'NUXT_PUBLIC_API_URL', framework: 'Nuxt' }
  if (has('gatsby')) return { mode: 'env', envKey: 'GATSBY_API_URL', framework: 'Gatsby' }
  if (has('astro') || has('@sveltejs/kit'))
    return {
      mode: 'env',
      envKey: 'PUBLIC_API_URL',
      framework: has('astro') ? 'Astro' : 'SvelteKit'
    }
  if (has('react-scripts'))
    return { mode: 'env', envKey: 'REACT_APP_API_URL', framework: 'Create React App' }
  if (has('vite')) return { mode: 'env', envKey: 'VITE_API_URL', framework: 'Vite' }
  return { mode: 'proxy', envKey: null, framework: 'unknown' }
}

const httpsUrl = (url: string): string => {
  const u = new URL(url)
  if (u.protocol !== 'https:') throw new Error('The backend address must start with https://')
  return u.origin
}

// Add (or update) the /api rewrite in vercel.json, keeping everything else
function writeProxy(folderPath: string, backendUrl: string): { changed: boolean } {
  const file = join(folderPath, 'vercel.json')
  let config: Record<string, unknown> = {}
  if (existsSync(file)) {
    try {
      config = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      throw new Error("vercel.json in your project isn't valid JSON. Fix it first.")
    }
  }
  if (config.routes) {
    throw new Error(
      'Your vercel.json uses "routes", which can\'t be mixed with rewrites. Use the env var option instead.'
    )
  }
  const destination = `${httpsUrl(backendUrl)}/api/:path*`
  const rewrites = Array.isArray(config.rewrites) ? [...config.rewrites] : []
  const i = rewrites.findIndex((r) => r && (r as { source?: string }).source === PROXY_SOURCE)
  const rule = { source: PROXY_SOURCE, destination }
  if (i >= 0 && (rewrites[i] as { destination?: string }).destination === destination) {
    return { changed: false }
  }
  if (i >= 0) rewrites[i] = rule
  else rewrites.unshift(rule) // first, so it wins over catch-all rules
  writeJsonAtomic(file, { ...config, rewrites })
  return { changed: true }
}

export function registerWiringIpc(): void {
  ipcMain.handle('wiring:detect', (_e, folderPath: string) => {
    if (!isPickedFolder(folderPath))
      throw new Error('Please choose this folder again in the Code block')
    return detectFrontend(folderPath)
  })

  ipcMain.handle('wiring:write-proxy', (_e, folderPath: string, backendUrl: string) => {
    if (!isPickedFolder(folderPath))
      throw new Error('Please choose this folder again in the Code block')
    return writeProxy(folderPath, backendUrl)
  })

  // Public URL as a readable (Config) variable: it ends up in the browser anyway
  ipcMain.handle(
    'wiring:set-vercel-env',
    async (_e, projectId: string, key: string, backendUrl: string) => {
      if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error('Not a valid variable name')
      await vercelApi(`/v10/projects/${encodeURIComponent(projectId)}/env`, {
        method: 'POST',
        query: { upsert: 'true' },
        body: {
          key,
          value: httpsUrl(backendUrl),
          type: 'encrypted',
          visibility: 'config',
          target: ['production', 'preview', 'development']
        }
      })
    }
  )
}
