import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { basename, dirname, extname, join, relative, resolve, sep } from 'path'

// The deploy doctor's rules: read a failed build's log and say, in plain
// words, what went wrong and what would fix it. Pure: reads the project's
// files but changes nothing. The fixes themselves live in deploy-doctor.ts.

export type Fix =
  | { kind: 'vercel-env'; name: string; value: string } // a setting that isn't a secret
  | { kind: 'vercel-settings'; patch: Record<string, string> }
  | { kind: 'send-key'; name: string } // it's in the local .env: send it
  | { kind: 'ask-key'; name: string } // nobody has it yet: the person types it
  | { kind: 'fix-import'; file: string; from: string; to: string } // then save and push
  | { kind: 'install-package'; name: string; dev: boolean } // then save and push

export type Diagnosis = {
  id: string
  title: string // one short line
  explain: string // why, in plain words
  fix?: Fix
  fixLabel?: string // the button
  where?: string // "src/App.tsx line 12", when known
  details: string // the log lines it came from, for "Show details"
}

type Ctx = {
  log: string // the build log, newest last
  error: string // Vercel's own error message
  folder?: string // the project on this computer, when known
  localKeys: string[] // names in the local .env files
}

type Pkg = {
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

function readPkg(folder?: string): Pkg | null {
  if (!folder) return null
  try {
    return JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as Pkg
  } catch {
    return null
  }
}

const deps = (p: Pkg | null): Record<string, string> => ({
  ...p?.dependencies,
  ...p?.devDependencies
})

// The lines around where it went wrong, for "Show details"
function around(log: string, re: RegExp, before = 3, after = 6): string {
  const lines = log.split('\n')
  const i = lines.findIndex((l) => re.test(l))
  if (i < 0) return lines.slice(-12).join('\n')
  return lines.slice(Math.max(0, i - before), i + after).join('\n')
}

// "lodash/merge" -> "lodash", "@supabase/supabase-js/dist" -> "@supabase/supabase-js"
function packageName(spec: string): string | null {
  if (spec.startsWith('.') || spec.startsWith('/') || /^[a-z]+:/.test(spec)) return null
  const parts = spec.split('/')
  const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
  return /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name) ? name : null
}

const BUILTIN = new Set([
  'fs',
  'path',
  'os',
  'crypto',
  'http',
  'https',
  'url',
  'util',
  'stream',
  'events',
  'child_process',
  'buffer',
  'zlib',
  'net',
  'tls',
  'dns',
  'module',
  'process',
  'assert',
  'querystring',
  'readline'
])

const EXTS = [
  '',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.cjs',
  '.json',
  '.css',
  '.scss',
  '.vue',
  '.svelte'
]

// A file name that matches when capital letters are ignored (Windows) but not exactly (Vercel)
function caseMismatch(
  folder: string,
  importer: string,
  spec: string
): { to: string; actual: string } | null {
  const base = resolve(folder)
  const from = resolve(base, importer)
  const target = resolve(dirname(from), spec)
  if (!target.startsWith(base + sep)) return null
  const relParts = relative(base, target).split(sep)
  // Walk down from the project folder, matching each name exactly or ignoring case
  let dir = base
  const fixed: string[] = []
  for (let i = 0; i < relParts.length; i++) {
    const want = relParts[i]
    const last = i === relParts.length - 1
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return null
    }
    let hit = names.find((n) => n === want)
    if (!hit) hit = names.find((n) => n.toLowerCase() === want.toLowerCase())
    if (!hit && last) {
      // "./Header" can mean Header.jsx or Header/index.jsx
      for (const ext of EXTS.slice(1)) {
        const h = names.find((n) => n.toLowerCase() === (want + ext).toLowerCase())
        if (h) {
          hit = h.slice(0, h.length - ext.length)
          break
        }
      }
    }
    if (!hit) return null
    fixed.push(hit)
    dir = join(dir, hit)
  }
  const exact = fixed.join('/') === relParts.join('/')
  if (exact) return null
  // Keep how the import was written ("./", "../"), only change the names
  const specParts = spec.split('/')
  const tail = fixed.slice(-specParts.filter((p) => p !== '.' && p !== '..').length)
  const kept = specParts.filter((p) => p === '.' || p === '..')
  const to = [...kept, ...tail].join('/')
  return to === spec ? null : { to, actual: fixed.join('/') }
}

// Which output folder the project's build makes
function outputDir(p: Pkg | null): string | null {
  const d = deps(p)
  if ('vite' in d) return 'dist'
  if ('react-scripts' in d) return 'build'
  if ('@vue/cli-service' in d) return 'dist'
  if ('parcel' in d) return 'dist'
  return null
}

type Rule = (c: Ctx, all: string) => Diagnosis | null

const RULES: Rule[] = [
  // Create React App on Vercel: warnings stop the build
  (c, all) => {
    const re = /Treating warnings as errors because process\.env\.CI = true/
    if (!re.test(all)) return null
    return {
      id: 'ci-warnings',
      title: 'Small code warnings stopped the build',
      explain:
        "Your code has warnings (like an unused variable). On your computer they're only warnings, but on Vercel, Create React App treats them as errors. oneroof can tell Vercel to let warnings through.",
      fix: { kind: 'vercel-env', name: 'CI', value: 'false' },
      fixLabel: 'Let warnings through',
      details: around(c.log, re, 2, 12)
    }
  },

  // An import that can't be found
  (c, all) => {
    const pats: Array<{ re: RegExp; spec: number; importer?: number }> = [
      { re: /Could not resolve ["']([^"']+)["'] from ["']([^"']+)["']/, spec: 1, importer: 2 },
      {
        re: /\[vite\]: Rollup failed to resolve import ["']([^"']+)["'] from ["']([^"']+)["']/,
        spec: 1,
        importer: 2
      },
      {
        re: /Module not found: (?:Error: )?Can't resolve ["']([^"']+)["'] in ["']([^"']+)["']/,
        spec: 1,
        importer: 2
      },
      { re: /Cannot find module ["']([^"']+)["']/, spec: 1 },
      {
        re: /Failed to resolve import ["']([^"']+)["'] from ["']([^"']+)["']/,
        spec: 1,
        importer: 2
      }
    ]
    for (const p of pats) {
      const m = all.match(p.re)
      if (!m) continue
      const spec = m[p.spec]
      let importer = p.importer ? m[p.importer] : undefined
      const details = around(c.log, p.re, 2, 6)
      const pkgName = packageName(spec)
      if (pkgName) {
        if (BUILTIN.has(pkgName.replace(/^node:/, ''))) return null
        const listed = pkgName in deps(readPkg(c.folder))
        if (listed) {
          return {
            id: 'package-broken',
            title: `The package ${pkgName} couldn't be loaded`,
            explain: `${pkgName} is in package.json, but the build couldn't use "${spec}". The version may have changed how it's imported. Check its docs for the right import.`,
            details
          }
        }
        return {
          id: 'package-missing',
          title: `Your code uses ${pkgName}, but it isn't in package.json`,
          explain: `It works on your computer because ${pkgName} was installed there once. Vercel only installs what package.json lists. oneroof can add it to package.json, save, and put it online again.`,
          fix: c.folder ? { kind: 'install-package', name: pkgName, dev: false } : undefined,
          fixLabel: c.folder ? `Add ${pkgName} and try again` : undefined,
          details
        }
      }
      // A file in the project. Webpack names the folder, Vite names the file.
      if (c.folder && importer) {
        importer = importer.replace(/^\/vercel\/path\d+\//, '').replace(/\\/g, '/')
        let importerFile = importer
        if (
          !extname(importer) ||
          (existsSync(join(c.folder, importer)) && statSync(join(c.folder, importer)).isDirectory())
        ) {
          importerFile = join(importer, '__x__') // webpack gave the folder: resolve from inside it
        }
        const mis = caseMismatch(c.folder, importerFile, spec)
        if (mis) {
          const real = importerFile.endsWith('__x__') ? null : importerFile
          return {
            id: 'import-case',
            title: 'A file name differs in capital letters',
            explain: `Your code imports "${spec}", but the file is "${basename(mis.actual)}". Windows doesn't mind the difference, so it works on your computer; Vercel runs on Linux, where capital letters count.${real ? ' oneroof can fix the import, save, and put it online again.' : ''}`,
            fix: real ? { kind: 'fix-import', file: real, from: spec, to: mis.to } : undefined,
            fixLabel: real ? 'Fix the name and try again' : undefined,
            where: real ?? importer,
            details
          }
        }
      }
      return {
        id: 'file-missing',
        title: `A file your code imports isn't on GitHub: ${spec}`,
        explain:
          "Your code imports a file that Vercel can't find. It may not be saved to GitHub yet (check .gitignore), or it was moved or renamed.",
        where: importer,
        details
      }
    }
    return null
  },

  // A key the code needs at build time
  (c, all) => {
    const pats = [
      /(?:Missing|missing|Required) (?:required )?(?:environment variable|env(?:ironment)? var(?:iable)?)s?[:\s]+["'`]?([A-Z][A-Z0-9_]{2,})/,
      /Environment variable not found: ([A-Z][A-Z0-9_]{2,})/,
      /process\.env\.([A-Z][A-Z0-9_]{2,}) is (?:undefined|not defined|not set)/,
      /\b([A-Z][A-Z0-9]*_[A-Z0-9_]+) (?:is not set|is missing|is required|must be set)/
    ]
    let name: string | null = null
    let re: RegExp | null = null
    for (const p of pats) {
      const m = all.match(p)
      if (m) {
        name = m[1]
        re = p
        break
      }
    }
    // Supabase's own message names no key
    if (!name && /supabaseUrl is required|supabaseKey is required/.test(all)) {
      re = /supabase(Url|Key) is required/
      const wantUrl = /supabaseUrl is required/.test(all)
      name =
        c.localKeys.find((k) => (wantUrl ? /SUPABASE_URL$/ : /SUPABASE_(ANON_)?KEY$/).test(k)) ??
        (wantUrl ? 'VITE_SUPABASE_URL' : 'VITE_SUPABASE_ANON_KEY')
    }
    if (!name || !re) return null
    const local = c.localKeys.includes(name)
    return {
      id: 'key-missing',
      title: `Vercel doesn't have the key ${name}`,
      explain: local
        ? `${name} is in the .env file on your computer, but Vercel never got it (.env files aren't saved to GitHub, on purpose). oneroof can send it to Vercel and try again.`
        : `Your site needs a key called ${name}, and neither your computer's .env file nor Vercel has it. Paste its value and oneroof keeps it in .env, sends it to Vercel and tries again.`,
      fix: local ? { kind: 'send-key', name } : { kind: 'ask-key', name },
      fixLabel: local ? `Send ${name} and try again` : `Add ${name}`,
      details: around(c.log, re, 2, 4)
    }
  },

  // TypeScript errors: the preview doesn't check types, the build does
  (c, all) => {
    const re = /(\S+\.tsx?)(?:\((\d+),\d+\)|:(\d+):\d+)\s*[-:]?\s*error (TS\d+): (.+)/
    const m = all.match(re)
    if (!m && !/error TS\d+:/.test(all)) return null
    const file = m?.[1]
    const line = m?.[2] ?? m?.[3]
    const msg = m?.[5]?.trim()
    const count = (all.match(/error TS\d+:/g) ?? []).length
    const build = readPkg(c.folder)?.scripts?.build ?? ''
    const strip = build.match(/^\s*(?:vue-)?tsc(?:\s+[-\w=]+)*\s*&&\s*(.+)$/)
    return {
      id: 'type-errors',
      title:
        count > 1 ? `${count} type errors stopped the build` : 'A type error stopped the build',
      explain: `Your site runs in the preview, which doesn't check types, but the build command checks them first and stops.${msg ? ` First one: ${msg}` : ''}${strip ? ` oneroof can build without the check for now (Vercel runs "${strip[1]}"); fix the types later.` : ''}`,
      fix: strip ? { kind: 'vercel-settings', patch: { buildCommand: strip[1] } } : undefined,
      fixLabel: strip ? 'Build without the type check' : undefined,
      where: file ? `${file}${line ? ` line ${line}` : ''}` : undefined,
      details: around(c.log, /error TS\d+:/, 1, 8)
    }
  },

  // Packages that don't agree on versions
  (c, all) => {
    const re = /ERESOLVE (?:unable to resolve dependency tree|could not resolve)/
    if (!re.test(all)) return null
    return {
      id: 'peer-deps',
      title: 'Two packages want different versions of the same thing',
      explain:
        'npm stopped because some packages ask for different versions of a shared package. It usually still works if npm is told to go ahead (like it often does on your computer). oneroof can set Vercel to install that way.',
      fix: { kind: 'vercel-settings', patch: { installCommand: 'npm install --legacy-peer-deps' } },
      fixLabel: 'Install anyway and try again',
      details: around(c.log, re, 1, 10)
    }
  },

  // Built, but the files ended up somewhere Vercel didn't look
  (c, all) => {
    const re = /No Output Directory named ["']([^"']+)["'] found/
    const m = all.match(re)
    if (!m) return null
    const want = outputDir(readPkg(c.folder))
    const fixable = want && want !== m[1]
    return {
      id: 'output-dir',
      title: `Vercel looked for the built site in "${m[1]}" and it wasn't there`,
      explain: fixable
        ? `This project's build puts the site in "${want}". oneroof can tell Vercel to look there.`
        : "The build finished, but the site's files went to a different folder. Check where your build command puts them.",
      fix: fixable ? { kind: 'vercel-settings', patch: { outputDirectory: want! } } : undefined,
      fixLabel: fixable ? `Use "${want}" and try again` : undefined,
      details: around(c.log, re, 2, 3)
    }
  },

  // node_modules from Windows saved to GitHub
  (c, all) => {
    const re =
      /node_modules\/\.bin\/[\w.-]+: Permission denied|: Permission denied\s*$|Error: spawn .*node_modules.* EACCES/m
    if (!re.test(all)) return null
    return {
      id: 'node-modules-in-git',
      title: 'The node_modules folder was saved to GitHub',
      explain:
        "Programs installed on Windows don't run on Vercel's Linux computers. node_modules should never be saved to GitHub; Vercel installs it fresh. Add node_modules to .gitignore and remove it from GitHub.",
      details: around(c.log, re, 2, 3)
    }
  },

  // A build tool that isn't installed
  (c, all) => {
    const re =
      /sh: (?:line \d+: )?([\w.-]+): (?:command )?not found|(?:^|\s)([\w.-]+): command not found/m
    const m = all.match(re)
    if (!m) return null
    const tool = m[1] ?? m[2]
    const pkg = {
      vite: 'vite',
      'react-scripts': 'react-scripts',
      next: 'next',
      tsc: 'typescript',
      parcel: 'parcel'
    }[tool]
    const listed = pkg ? pkg in deps(readPkg(c.folder)) : true
    return {
      id: 'tool-missing',
      title: `The build needs ${tool}, which isn't installed`,
      explain:
        pkg && !listed
          ? `The build command runs ${tool}, but package.json doesn't list ${pkg}, so Vercel never installs it. oneroof can add it and try again.`
          : `The build command runs ${tool}, and Vercel couldn't find it.`,
      fix:
        pkg && !listed && c.folder ? { kind: 'install-package', name: pkg, dev: true } : undefined,
      fixLabel: pkg && !listed && c.folder ? `Add ${pkg} and try again` : undefined,
      details: around(c.log, re, 2, 3)
    }
  },

  // An old Node version
  (c, all) => {
    const re =
      /Node\.js (?:Version )?"?(\d+)(?:\.x)?"? (?:is (?:discontinued|deprecated|no longer supported)|has reached)|Found invalid Node\.js Version/
    if (!re.test(all)) return null
    return {
      id: 'node-version',
      title: 'The project asks for a Node.js version Vercel no longer has',
      explain: 'oneroof can set the project to Node.js 22, which Vercel supports.',
      fix: { kind: 'vercel-settings', patch: { nodeVersion: '22.x' } },
      fixLabel: 'Use Node.js 22 and try again',
      details: around(c.log, re, 2, 3)
    }
  },

  // Ran out of memory while building
  (c, all) => {
    const re = /JavaScript heap out of memory|FATAL ERROR: Reached heap limit/
    if (!re.test(all)) return null
    return {
      id: 'out-of-memory',
      title: 'The build ran out of memory',
      explain:
        'Big projects can need more memory than Node.js gives by default. oneroof can give the build more.',
      fix: { kind: 'vercel-env', name: 'NODE_OPTIONS', value: '--max-old-space-size=6144' },
      fixLabel: 'Give it more memory and try again',
      details: around(c.log, re, 2, 3)
    }
  }
]

export function diagnose(c: Ctx): Diagnosis | null {
  const all = `${c.log}\n${c.error}`
  for (const rule of RULES) {
    try {
      const d = rule(c, all)
      if (d) return d
    } catch {
      /* one rule failing never hides the others */
    }
  }
  return null
}

// Names (never values) in the project's .env files
export function localKeyNames(folder?: string): string[] {
  if (!folder) return []
  const names = new Set<string>()
  for (const f of ['.env', '.env.local', '.env.production', '.env.production.local']) {
    try {
      for (const line of readFileSync(join(folder, f), 'utf8').split(/\r?\n/)) {
        const m = line.trim().match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/)
        if (m) names.add(m[1])
      }
    } catch {
      /* no such file */
    }
  }
  return [...names]
}

// The last diagnosis for each Vercel block, until it deploys again
export type Remembered = { diagnosis: Diagnosis; projectId: string; folder?: string }
export const diagnoses = new Map<string, Remembered>()
