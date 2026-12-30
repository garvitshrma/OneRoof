import { existsSync, readFileSync } from 'fs'
import { join } from 'path'

// The preview doctor's rules: read what the running project printed (and the
// page's own errors) and say, in plain words, what went wrong and what would
// fix it. Pure: reads package.json and .env names, changes nothing.

export type PreviewFix =
  | { kind: 'install-package'; name: string; dev: boolean } // add it to package.json
  | { kind: 'npm-install'; legacy?: boolean } // install what package.json lists
  | { kind: 'ask-key'; name: string; backend?: boolean } // the person types its value, it goes in .env
  | { kind: 'pip-install'; name: string } // a Python package the backend imports
  | { kind: 'npm-rebuild'; name: string } // run a package's own install step again
  | { kind: 'ask-claude'; prompt: string } // a mistake in the code: Claude fixes it

export type PreviewDiagnosis = {
  id: string
  title: string
  explain: string
  fix?: PreviewFix
  fixLabel?: string
  where?: string
}

type Pkg = { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }

function readPkg(folder: string): Pkg | null {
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

// "lodash/merge" -> "lodash", "@supabase/supabase-js/dist" -> "@supabase/supabase-js"
function packageName(spec: string): string | null {
  if (/^(\.|\/|[A-Za-z]:|\w+:|#|~|@\/)/.test(spec)) return null // files, URLs, aliases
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
  'assert'
])

const installed = (folder: string, name: string): boolean =>
  existsSync(join(folder, 'node_modules', ...name.split('/'), 'package.json'))

function localKeyNames(folder: string): string[] {
  const names = new Set<string>()
  for (const f of ['.env', '.env.local', '.env.development', '.env.development.local']) {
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

// A missing package or file the code imports
function missingImport(text: string, folder: string): PreviewDiagnosis | null {
  const pats: Array<{ re: RegExp; importer?: number }> = [
    { re: /Failed to resolve import ["']([^"']+)["'] from ["']([^"']+)["']/, importer: 2 },
    {
      re: /dependencies are imported but could not be resolved:\s*([@\w./-]+)(?:\s*\(imported by ([^)]+)\))?/,
      importer: 2
    },
    {
      re: /Module not found: (?:Error: )?Can't resolve ["']([^"']+)["'](?: in ["']([^"']+)["'])?/,
      importer: 2
    },
    { re: /Cannot find (?:module|package) ["']([^"']+)["'](?: imported from (\S+))?/, importer: 2 },
    { re: /Could not resolve ["']([^"']+)["'](?: from ["']([^"']+)["'])?/, importer: 2 }
  ]
  for (const p of pats) {
    const m = text.match(p.re)
    if (!m) continue
    const spec = m[1]
    const importer = p.importer ? m[p.importer]?.replace(/\\/g, '/') : undefined
    const name = packageName(spec)
    if (name) {
      if (BUILTIN.has(name.replace(/^node:/, ''))) continue
      const listed = name in deps(readPkg(folder))
      if (listed && !installed(folder, name)) {
        return {
          id: 'packages-not-installed',
          title: `${name} is in package.json but isn't installed yet`,
          explain:
            "The project's packages aren't all installed on this computer (maybe package.json changed after the last install). oneroof can install them and start the preview again.",
          fix: { kind: 'npm-install' },
          fixLabel: 'Install the packages'
        }
      }
      if (!listed) {
        return {
          id: 'package-missing',
          title: `Your code uses ${name}, but it isn't installed`,
          explain: `The code imports ${name}, and it isn't in package.json. oneroof can install it (it's added to package.json, so it works online too) and start the preview again.`,
          fix: { kind: 'install-package', name, dev: false },
          fixLabel: `Install ${name}`,
          where: importer
        }
      }
      continue // installed and listed: something else is wrong
    }
    return {
      id: 'file-missing',
      title: `A file your code imports can't be found: ${spec}`,
      explain: `${importer ? `${importer} imports` : 'The code imports'} "${spec}", and there's no file there. It may have been renamed, moved or deleted. Claude can find the right file and fix the import.`,
      fix: {
        kind: 'ask-claude',
        prompt: `My preview in oneroof shows this error: the code${importer ? ` in ${importer}` : ''} imports "${spec}" and that file can't be found. Find the right file (it may have been renamed or moved), fix the import, then check with get_preview.`
      },
      fixLabel: 'Fix it with Claude',
      where: importer
    }
  }
  return null
}

// A typing mistake in the code (Vite, esbuild, Babel, Next, TypeScript in the browser)
function codeMistake(text: string): PreviewDiagnosis | null {
  const pats: Array<{ re: RegExp; file: number; line: number; msg: number }> = [
    // esbuild: "src/App.jsx:12:5: ERROR: Expected ")" but found "}""
    {
      re: /([\w./\\-]+\.(?:[jt]sx?|vue|svelte|css)):(\d+):\d+: ERROR: ([^\n]+)/,
      file: 1,
      line: 2,
      msg: 3
    },
    // Babel (plugin-react): "C:/proj/src/App.jsx: Unexpected token (12:5)"
    { re: /([\w./\\:-]+\.(?:[jt]sx?)): ([^\n(]+?) \((\d+):\d+\)/, file: 1, line: 3, msg: 2 },
    // Next / webpack: "./src/App.js\nError: x Expected ..." keeps the file on its own line
    {
      re: /\.\/([\w./-]+\.(?:[jt]sx?))\s*\n(?:Error: )?\s*(?:x\s+)?([^\n]+?)(?:\s+at line (\d+))?\s*$/m,
      file: 1,
      line: 3,
      msg: 2
    },
    // PostCSS / CSS
    { re: /\[postcss\] ([\w./\\:-]+\.css):(\d+):\d+: ([^\n]+)/, file: 1, line: 2, msg: 3 }
  ]
  for (const p of pats) {
    const m = text.match(p.re)
    if (!m) continue
    const file = m[p.file]
      .replace(/\\/g, '/')
      .replace(/^.*?\/(src|app|pages|components|public)\//, '$1/')
    const line = m[p.line]
    const msg = m[p.msg].trim().replace(/\s+/g, ' ').slice(0, 160)
    const where = `${file}${line ? ` line ${line}` : ''}`
    return {
      id: 'code-mistake',
      title: `There's a typing mistake in ${file}`,
      explain: `The code can't be read at ${where}: "${msg}". Often it's a missing bracket, quote or comma. Claude can look at it and fix it.`,
      fix: {
        kind: 'ask-claude',
        prompt: `My preview in oneroof stopped with this error in ${where}: "${msg}". Fix the mistake, change nothing else, then check with get_preview that the error is gone.`
      },
      fixLabel: 'Fix it with Claude',
      where
    }
  }
  return null
}

// A key the code needs while running
function missingKey(text: string, folder: string): PreviewDiagnosis | null {
  const local = localKeyNames(folder)
  let name: string | null = null
  const pats = [
    /(?:Missing|missing|Required) (?:required )?(?:environment variable|env(?:ironment)? var(?:iable)?)s?[:\s]+["'`]?([A-Z][A-Z0-9_]{2,})/,
    /Environment variable not found: ([A-Z][A-Z0-9_]{2,})/,
    /\b([A-Z][A-Z0-9]*_[A-Z0-9_]+) (?:is not set|is missing|is required|must be set)/
  ]
  for (const p of pats) {
    const m = text.match(p)
    if (m) {
      name = m[1]
      break
    }
  }
  if (!name && /supabaseUrl is required|supabaseKey is required/.test(text)) {
    const wantUrl = /supabaseUrl is required/.test(text)
    const re = wantUrl ? /SUPABASE_URL$/ : /SUPABASE_(ANON_|PUBLISHABLE_)?KEY$/
    name =
      local.find((k) => re.test(k)) ?? (wantUrl ? 'VITE_SUPABASE_URL' : 'VITE_SUPABASE_ANON_KEY')
  }
  if (!name) return null
  if (local.includes(name)) {
    return {
      id: 'key-not-loaded',
      title: `${name} is in .env, but the site didn't get it`,
      explain: `The key is in your .env file, but the running site doesn't see it. Changes to .env only count after a restart${/^(VITE_|NEXT_PUBLIC_|REACT_APP_)/.test(name) ? '' : ', and keys used in the browser need a prefix like VITE_'}. Press Try again to restart.`
    }
  }
  return {
    id: 'key-missing',
    title: `Your site needs a key called ${name}`,
    explain: `Paste its value and oneroof keeps it in the .env file on your computer (it never goes to GitHub), then starts the preview again.`,
    fix: { kind: 'ask-key', name },
    fixLabel: `Add ${name}`
  }
}

// Python import names that differ from their package names
const PY_PACKAGES: Record<string, string> = {
  rest_framework: 'djangorestframework',
  corsheaders: 'django-cors-headers',
  dj_database_url: 'dj-database-url',
  decouple: 'python-decouple',
  dotenv: 'python-dotenv',
  environ: 'django-environ',
  psycopg2: 'psycopg2-binary',
  jwt: 'PyJWT',
  rest_framework_simplejwt: 'djangorestframework-simplejwt',
  PIL: 'Pillow',
  cv2: 'opencv-python',
  sklearn: 'scikit-learn',
  yaml: 'PyYAML',
  bs4: 'beautifulsoup4',
  dateutil: 'python-dateutil',
  google: 'google-auth',
  jose: 'python-jose',
  multipart: 'python-multipart',
  whitenoise: 'whitenoise',
  razorpay: 'razorpay',
  stripe: 'stripe'
}

// The backend's own problems (Python)
function pythonProblem(text: string): PreviewDiagnosis | null {
  const missing = /ModuleNotFoundError: No module named '([\w.]+)'/.exec(text)
  if (missing) {
    const mod = missing[1].split('.')[0]
    const pkg = PY_PACKAGES[mod] ?? mod.replace(/_/g, '-')
    return {
      id: 'py-package-missing',
      title: `The backend uses ${mod}, but it isn't installed`,
      explain: `Your Python code imports ${mod}, and it isn't installed in the backend's environment. oneroof can install ${pkg} (and add it to requirements.txt, so it works online too), then start again.`,
      fix: { kind: 'pip-install', name: pkg },
      fixLabel: `Install ${pkg}`
    }
  }
  const key =
    /KeyError: ['"]([A-Z][A-Z0-9_]{2,})['"]/.exec(text) ??
    /(?:environ|getenv|config)\(?\[?['"]([A-Z][A-Z0-9_]{2,})['"].{0,40}(?:not set|not found|missing|undefined)/i.exec(
      text
    ) ??
    /UndefinedValueError: ([A-Z][A-Z0-9_]{2,}) not found/.exec(text)
  if (key) {
    return {
      id: 'py-key-missing',
      title: `The backend needs a key called ${key[1]}`,
      explain: `Paste its value and oneroof keeps it in the backend's .env file on your computer (never on GitHub), then starts it again.`,
      fix: { kind: 'ask-key', name: key[1], backend: true },
      fixLabel: `Add ${key[1]}`
    }
  }
  if (/SECRET_KEY setting must not be empty/.test(text)) {
    return {
      id: 'py-secret-key',
      title: 'Django needs a SECRET_KEY',
      explain:
        "Django won't start without a secret key. For running it on your computer any long random text works; oneroof keeps it in the backend's .env.",
      fix: { kind: 'ask-key', name: 'SECRET_KEY', backend: true },
      fixLabel: 'Add SECRET_KEY'
    }
  }
  if (/Microsoft Visual C\+\+ 14\.0 or greater is required/.test(text)) {
    const pg = /psycopg2(?!-binary)/.test(text)
    return {
      id: 'py-needs-compiler',
      title: "A Python package needs building tools Windows doesn't have",
      explain: pg
        ? 'psycopg2 has to be built from source on Windows. Change it to psycopg2-binary in requirements.txt (it works the same), then press Try again.'
        : 'One of the packages in requirements.txt has to be built from source, which needs Microsoft C++ Build Tools. Look for a "-binary" version of it, or a newer version that ships ready-made for Windows.'
    }
  }
  if (/Error: That port is already in use/.test(text)) {
    return {
      id: 'port-busy',
      title: "Another program is using the backend's port",
      explain:
        'Something else already runs on that port, often the same backend started in a terminal. Close it, then press Try again.'
    }
  }
  return null
}

type Rule = (text: string, folder: string) => PreviewDiagnosis | null

const RULES: Rule[] = [
  pythonProblem,
  // Packages that download a program while installing (Electron, esbuild,
  // Puppeteer's browser…) and got cut off
  (text) => {
    const electron = /Electron failed to install correctly/.test(text)
    const esbuild =
      /esbuild.{0,80}(?:installed esbuild for another platform|The package "@esbuild\/[\w-]+" could not be found)/i.test(
        text
      )
    const puppeteer = /Could not find (?:Chrome|Chromium|expected browser)/i.test(text)
    const name = electron ? 'electron' : esbuild ? 'esbuild' : puppeteer ? 'puppeteer' : null
    if (!name) return null
    return {
      id: 'download-cut',
      title: `${name[0].toUpperCase()}${name.slice(1)} didn't finish downloading`,
      explain: `While installing, ${name} downloads a program of its own. Newer npm (version 12) skips that step unless the project allows it, and a slow connection or an antivirus check can cut it off too. oneroof can allow ${name}'s install step (npm writes that into package.json) and run it again.`,
      fix: { kind: 'npm-rebuild', name },
      fixLabel: `Allow and download ${name}`
    }
  },
  // npm couldn't agree on versions while installing
  (text) =>
    /ERESOLVE (?:unable to resolve dependency tree|could not resolve)/.test(text)
      ? {
          id: 'peer-deps',
          title: 'Two packages want different versions of the same thing',
          explain:
            'npm stopped installing because packages ask for different versions of a shared one. It usually works if npm is told to go ahead. oneroof can install that way.',
          fix: { kind: 'npm-install', legacy: true },
          fixLabel: 'Install anyway'
        }
      : null,
  missingImport,
  // The dev tool itself isn't installed ("'vite' is not recognized", "vite: not found")
  (text, folder) => {
    const m =
      text.match(/'([\w.-]+)' is not recognized as an internal or external command/) ??
      text.match(/sh: (?:\d+: )?([\w.-]+): (?:command )?not found/) ??
      text.match(/(?:^|\s)([\w.-]+): command not found/m)
    if (!m) return null
    const tool = m[1]
    const pkg =
      {
        vite: 'vite',
        'react-scripts': 'react-scripts',
        next: 'next',
        nodemon: 'nodemon',
        tsc: 'typescript',
        astro: 'astro',
        'vue-cli-service': '@vue/cli-service'
      }[tool] ?? null
    const listed = pkg ? pkg in deps(readPkg(folder)) : false
    if (listed || existsSync(join(folder, 'node_modules')) === false) {
      return {
        id: 'packages-broken',
        title: `${tool} isn't installed in this project`,
        explain: `The project needs ${tool} to run, but the installed packages are missing or incomplete. oneroof can install them again.`,
        fix: { kind: 'npm-install' },
        fixLabel: 'Install the packages'
      }
    }
    if (pkg) {
      return {
        id: 'tool-missing',
        title: `The project needs ${tool}, which isn't in package.json`,
        explain: `The start command runs ${tool}, but package.json doesn't list it. oneroof can add it and start again.`,
        fix: { kind: 'install-package', name: pkg, dev: true },
        fixLabel: `Install ${pkg}`
      }
    }
    return null
  },
  missingKey,
  codeMistake,
  // A port that something else is using
  (text) => {
    // "Port 5173 is in use, trying another one..." is Vite moving on by itself: fine
    const kept = text
      .split('\n')
      .filter((l) => !/trying another one/i.test(l))
      .join('\n')
    const m = kept.match(
      /(?:Port|port) (\d{2,5}) is (?:already )?in use|EADDRINUSE[^\n]*?:(\d{2,5})/
    )
    if (!m) return null
    const port = m[1] ?? m[2]
    return {
      id: 'port-busy',
      title: `Another program is using port ${port}`,
      explain: `The project wants port ${port}, and something else already has it: often the same project running in a terminal (npm run dev). Close that, then press Try again.`
    }
  },
  // Node.js too old for the project
  (text) => {
    const m = text.match(/(?:requires|You are using) Node(?:\.js)? (?:version )?[v>=^~ ]*(\d+)/i)
    if (!m || !/(requires|upgrade|Unsupported|not supported)/i.test(text)) return null
    return {
      id: 'node-old',
      title: 'This project needs a newer Node.js',
      explain: `The project asks for Node.js ${m[1]} or newer. Install the latest LTS version from nodejs.org, then press Try again.`
    }
  }
]

// Lines that mean "it works again": errors before them were already fixed
const RECOVERED =
  /hmr update|page reload|ready in \d|compiled successfully|compiled in \d|✓ (?:Ready|Compiled)|webpack compiled/i

export function diagnosePreview(lines: string[], folder: string): PreviewDiagnosis | null {
  let from = Math.max(0, lines.length - 80)
  for (let i = lines.length - 1; i >= from; i--) {
    if (RECOVERED.test(lines[i])) {
      from = i + 1
      break
    }
  }
  const recent = lines.slice(from).join('\n')
  if (!recent.trim()) return null
  for (const rule of RULES) {
    try {
      const d = rule(recent, folder)
      if (d) return d
    } catch {
      /* one rule failing never hides the others */
    }
  }
  return null
}
