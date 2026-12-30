import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'

// Source labels for Point and change. While oneroof previews a Vite project,
// it starts Vite with a small config of its own that loads the project's own
// config exactly as it is and adds one plugin (resources/source-labels). The
// plugin marks each tag with the file and line that made it. The project's
// files are never touched: oneroof's config lives in node_modules/.oneroof,
// which git ignores, and only the dev server uses it.

const CONFIGS = ['ts', 'mts', 'js', 'mjs', 'cjs', 'cts'].map((e) => `vite.config.${e}`)
const failed = new Set<string>() // projects where it didn't work: run them the normal way

function pluginPath(): string {
  const appPath = app.getAppPath()
  const root = appPath.endsWith('app.asar')
    ? appPath.replace(/app\.asar$/, 'app.asar.unpacked')
    : appPath
  return join(root, 'resources', 'source-labels', 'plugin.cjs')
}

function usesJsx(folder: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
    const deps = { ...pkg.dependencies, ...pkg.devDependencies }
    return ['react', 'preact', 'solid-js'].some((d) => d in deps)
  } catch {
    return false
  }
}

// A plain "vite" dev script, like "vite" or "vite --port 3000"
function plainVite(script: string): boolean {
  return /^\s*vite(\s|$)/.test(script) && !/(&&|\|\||[|;]|--config\b|(^|\s)-c\s)/.test(script)
}

// The --config to pass to Vite, or null to run the project the normal way
export function sourceLabelsConfig(folder: string, script: string): string | null {
  const dir = resolve(folder)
  if (failed.has(dir) || !plainVite(script) || !usesJsx(dir)) return null
  if (!existsSync(join(dir, 'node_modules', 'vite'))) return null
  const plugin = pluginPath()
  if (!existsSync(plugin)) return null
  const own = CONFIGS.map((c) => join(dir, c)).find((p) => existsSync(p)) ?? null
  const out = join(dir, 'node_modules', '.oneroof')
  try {
    mkdirSync(out, { recursive: true })
    const file = join(out, 'vite.config.mjs')
    writeFileSync(
      file,
      `// Made by oneroof for its live preview. Safe to delete; it comes back when needed.
import { createRequire } from 'module'
import { loadConfigFromFile, mergeConfig } from 'vite'

const require = createRequire(import.meta.url)
const labels = require(${JSON.stringify(plugin)})
const root = ${JSON.stringify(dir)}

export default async (env) => {
  const loaded = await loadConfigFromFile(env, ${own ? JSON.stringify(own) : 'undefined'}, root)
  return mergeConfig(loaded ? loaded.config : {}, { plugins: [labels({ root })] })
}
`
    )
    return file
  } catch {
    return null
  }
}

// It didn't start with labels: next time (and right away) run it without
export function sourceLabelsFailed(folder: string): void {
  failed.add(resolve(folder))
}
