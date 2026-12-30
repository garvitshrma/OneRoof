import { app, dialog, ipcMain } from 'electron'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { randomBytes, timingSafeEqual } from 'crypto'
import { existsSync, readFileSync, statSync } from 'fs'
import { basename, isAbsolute, join, resolve } from 'path'
import { writeJsonAtomic } from './storage'
import { getQuickState, mainWindowRef, sendToMainWindow } from './quick'
import { latestDeployment, rollback as rollbackVercel } from './vercel'
import { latestRenderDeploy, rollbackRender } from './render'
import { setSecret } from './secrets'
import { isPickedFolder, rememberPickedFolder } from './folders'
import { scanProject } from './scan'
import { addToClaudeCode, claudeCodeStatus } from './claude-code'
import { addToEditor, editorStatus, type DesktopEditor } from './editor-config'
import { openPreview, previewState, waitForPreview, type PreviewState } from './preview'
import { latestSelection, selectionPrompt } from './point'
import { lookAtPreview, selectionImage } from './preview-look'

// oneroof as an MCP server: Claude, Cursor and Claude Code can list projects,
// check them and put them online. AI editors start a small bridge program
// (resources/mcp-bridge.cjs) that passes messages to this endpoint.
//
// Safety:
//   - off until switched on in Settings
//   - listens on this computer only (127.0.0.1), and checks the Host header so
//     a website can't reach it by pointing a domain at 127.0.0.1
//   - needs a secret key (the bridge reads it from oneroof's settings folder)
//   - refuses anything sent from a web page (browsers always send Origin)
//   - anything that changes something online asks you first

type McpConfig = { enabled: boolean; token: string; port: number }
const DEFAULT_PORT = 47821
const PROTOCOL = '2025-06-18'

const configFile = (): string => join(app.getPath('userData'), 'mcp.json')
let config: McpConfig = { enabled: false, token: '', port: DEFAULT_PORT }
let server: Server | null = null
const sessions = new Map<string, string>() // session id → the editor's name
const trusted = new Set<string>() // projects you said not to ask about again (until restart)

function loadConfig(): McpConfig {
  try {
    const c = JSON.parse(readFileSync(configFile(), 'utf8')) as Partial<McpConfig>
    return {
      enabled: c.enabled === true,
      token: typeof c.token === 'string' && c.token.length >= 32 ? c.token : newToken(),
      port: typeof c.port === 'number' ? c.port : DEFAULT_PORT
    }
  } catch {
    return { enabled: false, token: newToken(), port: DEFAULT_PORT }
  }
}
const newToken = (): string => randomBytes(32).toString('hex')
const saveConfig = (): void => writeJsonAtomic(configFile(), config)

// ───────────── Projects, as the main window last published them ─────────────

type Project = {
  codeId: string
  canvasId?: string
  title: string
  status: 'online' | 'offline' | 'github' | 'busy'
  label: string
  website?: string
  folderPath?: string
  vercelProjectId?: string
  renderServiceId?: string
  hasSecrets?: boolean
  progress?: {
    index: number
    total: number
    step: string
    live?: string
    state: string
    error?: string
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function projects(): Promise<Project[]> {
  // Just started? Give the window a moment to publish its projects
  for (let i = 0; i < 20; i++) {
    const s = getQuickState() as { projects?: Project[] } | null
    if (s?.projects) return s.projects
    await sleep(250)
  }
  return []
}

class ToolError extends Error {}

async function findProject(name: unknown): Promise<Project> {
  const all = await projects()
  if (all.length === 0)
    throw new ToolError('oneroof has no projects yet. Use add_project with a folder first.')
  const want = String(name ?? '')
    .trim()
    .toLowerCase()
  if (!want)
    throw new ToolError(`Say which project. Projects: ${all.map((p) => p.title).join(', ')}`)
  const exact = all.filter(
    (p) =>
      p.title.toLowerCase() === want ||
      (p.folderPath && resolve(p.folderPath).toLowerCase() === resolve(String(name)).toLowerCase())
  )
  const match = exact.length ? exact : all.filter((p) => p.title.toLowerCase().includes(want))
  if (match.length === 1) return match[0]
  if (match.length === 0)
    throw new ToolError(
      `No project called "${name}". Projects: ${all.map((p) => p.title).join(', ')}`
    )
  throw new ToolError(
    `"${name}" matches several projects: ${match.map((p) => p.title).join(', ')}. Use the full name.`
  )
}

const STATUS: Record<Project['status'], string> = {
  online: 'online',
  offline: 'not online yet',
  github: 'on GitHub only (nothing to host)',
  busy: 'working right now'
}

// ───────────── Asking you first ─────────────

const friendly = (client: string): string => {
  const c = client.toLowerCase()
  if (c.includes('claude-code') || c.includes('claude code')) return 'Claude Code'
  if (c.includes('cursor')) return 'Cursor'
  if (c.includes('claude')) return 'Claude'
  return client || 'An AI editor'
}

async function approve(
  client: string,
  action: string,
  detail: string,
  projectKey?: string
): Promise<boolean> {
  if (projectKey && trusted.has(projectKey)) return true
  const parent = mainWindowRef()
  const opts: Electron.MessageBoxOptions = {
    type: 'question',
    title: 'oneroof',
    message: `${friendly(client)} wants to ${action}`,
    detail,
    buttons: ['Allow', 'Deny'],
    defaultId: 1, // Deny is the default, so an accidental Enter never allows
    cancelId: 1,
    noLink: true,
    ...(projectKey
      ? { checkboxLabel: "Don't ask again for this project until oneroof restarts" }
      : {})
  }
  const r =
    parent && parent.isVisible()
      ? await dialog.showMessageBox(parent, opts)
      : await dialog.showMessageBox(opts)
  if (r.response !== 0) return false
  if (projectKey && r.checkboxChecked) trusted.add(projectKey)
  return true
}

// ───────────── Tools ─────────────

type Tool = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  run: (args: Record<string, unknown>, client: string) => Promise<string | ToolOutput>
}

// A tool can send pictures too: AI editors look at them like a screenshot
type ToolImage = { data: string; mimeType: string }
type ToolOutput = { text: string; images?: ToolImage[] }

function ago(at: number): string {
  const s = Math.round((Date.now() - at) / 1000)
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`
  const h = Math.round(m / 60)
  return `${h} hour${h === 1 ? '' : 's'} ago`
}

const projectArg = {
  type: 'string',
  description: 'The project name as oneroof shows it (or its folder path)'
}

function describe(p: Project): string {
  const parts = [`${p.title}: ${STATUS[p.status]}`]
  if (p.website) parts.push(`website ${p.website}`)
  if (p.folderPath) parts.push(`folder ${p.folderPath}`)
  return parts.join(' · ')
}

// Start the same checklist as the "Save and update" button, then follow it
// Turn a failed step into something the editor can act on: what went wrong and
// what the user has to do (often a sign-in only they can do, in oneroof).
// Editors pass this on to the user, so it says "the user", not "you".
const NEXT_STEPS: Array<[RegExp, string]> = [
  [
    /github sign-in has expired|no longer accepts your sign-in|sign in to github|bad credentials|github.*401/i,
    'The user needs to sign in to GitHub again in oneroof (the GitHub block, then Sign in). Ask them to do that, then call put_online again.'
  ],
  [
    /NEEDS_GITHUB_ACCESS|access to (the|this) (github )?repo/i,
    "Vercel can't see this GitHub repo yet. The user needs to give Vercel access to it on GitHub (oneroof's Vercel block has the link). Ask them to, then call put_online again."
  ],
  [
    /vercel.*(log ?in|sign ?in|token|not authorized|forbidden)|(log ?in|sign ?in).*vercel/i,
    'The user needs to sign in to Vercel again in oneroof (the Vercel block, then Sign in). Ask them to do that, then call put_online again.'
  ],
  [
    /render.*(api key|sign in)|sign in to render/i,
    "The user needs to add a new Render API key in oneroof (the Render block). Ask them to do that, then call put_online again. Don't ask them to paste the key in chat."
  ],
  [
    /choose this folder again/i,
    'oneroof lost access to the project folder. The user needs to choose the folder again in the Code block, then call put_online again.'
  ],
  [
    /ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|network|offline|fetch failed/i,
    "This computer couldn't reach the internet. Check the connection, then call put_online again."
  ],
  [
    /limiting requests|didn't answer properly|try again in a|timed out/i,
    "It's temporary on the service's side. Wait a few minutes, then call put_online again."
  ],
  [
    /already (being pushed|deploying)|busy/i,
    'Another run is still going. Wait a minute, check with get_status, then try again.'
  ],
  [
    /build|deploy|error|failed/i,
    'Call get_status for the build log and the error, fix the code, then call put_online again.'
  ]
]

function explainFailure(step: string | undefined, error: string | undefined): string {
  let what = (error ?? 'unknown error').trim().replace(/\.+$/, '')
  if (what === 'NEEDS_GITHUB_ACCESS') what = 'Vercel has no access to this GitHub repo'
  const next = NEXT_STEPS.find(([re]) => re.test(what))?.[1]
  return `Step "${step ?? 'unknown'}" failed: ${what}. ${next ?? 'The user can open oneroof to see the details.'} Nothing after this step ran.`
}

function describePreview(s: PreviewState | null, title: string, full = false): string {
  if (!s) return 'No preview is open.'
  const lines: string[] = []
  switch (s.status) {
    case 'running':
      lines.push(
        s.mode === 'desktop'
          ? `${title} is a desktop app, running in its own window (not in oneroof's preview, so look_at_preview can't see it). Its output and errors are below.`
          : `${title} is live in the preview at ${s.url}. It updates as files change.`
      )
      break
    case 'needs-node':
      lines.push(
        `${title} needs Node.js, which isn't on this computer. The preview window has a button for the user to install it for oneroof. Ask them to press it, then call open_preview again.`
      )
      break
    case 'error':
    case 'stopped':
      lines.push(
        `The preview of ${title} ${s.status === 'error' ? "didn't start" : 'stopped'}: ${s.error ?? 'see the output'}.`
      )
      break
    default:
      lines.push(
        `The preview of ${title} is still getting ready: ${s.note ?? s.status}. Call get_preview in a moment.`
      )
  }
  if (s.backend) {
    const b = s.backend
    lines.push(
      `Backend: ${b.framework}${b.folder !== '.' ? ` in ${b.folder}/` : ''}, ${b.status}${b.url ? ` at ${b.url}` : ''}${b.error ? ` (${b.error})` : ''}. Its output lines start with "backend │".`
    )
  }
  if (s.diagnosis) {
    const d = s.diagnosis
    lines.push(
      `What's wrong: ${d.title}. ${d.explain}${d.where ? ` (${d.where})` : ''}${d.fix ? ` oneroof shows the user a "${d.fixLabel ?? 'Fix it'}" button for this in the preview.` : ''}`
    )
  }
  if (s.errors.length) lines.push('Recent errors:\n' + s.errors.slice(full ? -10 : -3).join('\n'))
  if (full && s.log.length) lines.push('Last output:\n' + s.log.slice(-15).join('\n'))
  return lines.join('\n\n')
}

async function runChecklist(p: Project, message?: string): Promise<string> {
  const busy = (await projects()).find((x) => x.status === 'busy')
  if (busy) throw new ToolError(`oneroof is busy with ${busy.title}. Try again when it's done.`)
  if (!sendToMainWindow('quick:put', { codeId: p.codeId, canvasId: p.canvasId, message })) {
    throw new ToolError("oneroof's window isn't ready. Open oneroof and try again.")
  }
  let seenRunning = false
  const until = Date.now() + 50_000 // editors give up on long tool calls; report back before that
  while (Date.now() < until) {
    await sleep(700)
    const now = (await projects()).find((x) => x.codeId === p.codeId && x.canvasId === p.canvasId)
    const pr = now?.progress
    if (pr?.state === 'running') seenRunning = true
    if (seenRunning && pr?.state === 'done') {
      return `Done. ${now?.title} is ${STATUS[now?.status ?? 'online']}${now?.website ? ` at ${now.website}` : ''}.`
    }
    if (seenRunning && pr?.state === 'error') {
      throw new ToolError(explainFailure(pr.step, pr.error))
    }
  }
  const now = (await projects()).find((x) => x.codeId === p.codeId)
  const pr = now?.progress
  return pr && pr.state === 'running'
    ? `Still working: step ${pr.index + 1} of ${pr.total}, ${pr.live ?? pr.step}. Call get_status in a minute to follow it.`
    : 'Started. Call get_status in a minute to follow it.'
}

const TOOLS: Tool[] = [
  {
    name: 'list_projects',
    description:
      'List the projects in oneroof with whether each is online and its website address.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const all = await projects()
      return all.length
        ? all.map(describe).join('\n')
        : 'No projects yet. Use add_project with a folder.'
    }
  },
  {
    name: 'get_status',
    description:
      "Check one project: whether it's online, any step running now, and the latest website (Vercel) and backend (Render) builds, with the error if one failed.",
    inputSchema: { type: 'object', properties: { project: projectArg }, required: ['project'] },
    run: async (a) => {
      const p = await findProject(a.project)
      const lines = [describe(p)]
      const pr = p.progress
      if (pr) {
        lines.push(
          pr.state === 'running'
            ? `Working: step ${pr.index + 1} of ${pr.total}, ${pr.live ?? pr.step}`
            : pr.state === 'error'
              ? `Last run failed at "${pr.step}": ${pr.error ?? ''}`
              : 'Last run finished.'
        )
      }
      if (p.vercelProjectId) {
        const d = await latestDeployment(p.vercelProjectId).catch(() => null)
        if (d) {
          lines.push(`Website build: ${d.state}, started ${new Date(d.createdAt).toISOString()}`)
          if (d.state === 'ERROR' && d.logs.length)
            lines.push(`Build log (last lines):\n${d.logs.slice(-8).join('\n')}`)
        }
      }
      if (p.renderServiceId) {
        const d = await latestRenderDeploy(p.renderServiceId).catch(() => null)
        if (d)
          lines.push(`Backend deploy: ${d.status}, started ${new Date(d.createdAt).toISOString()}`)
      }
      return lines.join('\n')
    }
  },
  {
    name: 'put_online',
    description:
      "Save the project's code to GitHub and put it online, or update it if it's already online (the same as oneroof's Save and update button). Waits up to about 50 seconds, then reports progress. The user approves this in oneroof.",
    inputSchema: {
      type: 'object',
      properties: {
        project: projectArg,
        message: {
          type: 'string',
          description: 'Optional short note about what changed (used as the commit message)'
        }
      },
      required: ['project']
    },
    run: async (a, client) => {
      const p = await findProject(a.project)
      const note = typeof a.message === 'string' ? a.message.slice(0, 200) : undefined
      const verb =
        p.status === 'github' ? 'save' : p.status === 'online' ? 'save and update' : 'put online'
      const ok = await approve(
        client,
        `${verb} "${p.title}"`,
        `This saves the folder's code to GitHub${p.status === 'github' ? '' : ' and deploys it'}.${note ? `\nNote: ${note}` : ''}`,
        `${p.canvasId}:${p.codeId}`
      )
      if (!ok) throw new ToolError('The user said no in oneroof. Nothing was changed.')
      return runChecklist(p, note)
    }
  },
  {
    name: 'add_project',
    description:
      'Put a new folder online: oneroof looks inside it, lays out what it needs (GitHub, website, backend, keys) on a new canvas and runs it. Reuses an existing GitHub repo, Vercel project or Render service. The user approves this in oneroof.',
    inputSchema: {
      type: 'object',
      properties: {
        folder: {
          type: 'string',
          description: 'Absolute path of the project folder on this computer'
        },
        go_online: {
          type: 'boolean',
          description:
            'Also put it online right away (default true). False only sets up the canvas.'
        }
      },
      required: ['folder']
    },
    run: async (a, client) => {
      const folder = typeof a.folder === 'string' ? a.folder : ''
      if (
        !folder ||
        !isAbsolute(folder) ||
        !existsSync(folder) ||
        !statSync(folder).isDirectory()
      ) {
        throw new ToolError('Give the full path of an existing folder on this computer.')
      }
      const goOnline = a.go_online !== false
      const known = (await projects()).find(
        (p) => p.folderPath && resolve(p.folderPath).toLowerCase() === resolve(folder).toLowerCase()
      )
      if (known)
        return `That folder is already the project "${known.title}". Use put_online to update it.`
      const ok = await approve(
        client,
        `add the folder "${basename(folder)}" to oneroof${goOnline ? ' and put it online' : ''}`,
        `${folder}\n\noneroof will be allowed to read this folder, save it to GitHub${goOnline ? ' and deploy it' : ''}.`
      )
      if (!ok) throw new ToolError('The user said no in oneroof. Nothing was changed.')
      // From now on this folder counts as one you picked yourself
      if (!isPickedFolder(folder)) rememberPickedFolder(folder)
      const scan = scanProject(folder)
      sendToMainWindow('quick:command', { type: 'add-folder', folderPath: folder, goOnline })
      const what = [
        scan.website && `a ${scan.website.framework}`,
        scan.backend && `a ${scan.backend.framework} backend`
      ]
        .filter(Boolean)
        .join(' and ')
      return `Setting up "${scan.name}" in oneroof (found ${what || (scan.appKind ? `a ${scan.appKind}, kept on GitHub only` : 'no website or backend, so GitHub only')}).${goOnline ? ' It will go online by itself; call get_status in a minute.' : ''}`
    }
  },
  {
    name: 'open_preview',
    description:
      "Run the project on the user's computer and show it live in oneroof's quick tab, which opens at the top of their screen, so they can watch while you edit. It updates as files change. Waits up to about 45 seconds, then says the address, or what went wrong. Changes nothing online. Use get_preview afterwards to read errors.",
    inputSchema: { type: 'object', properties: { project: projectArg }, required: ['project'] },
    run: async (a) => {
      const p = await findProject(a.project)
      if (!p.folderPath) throw new ToolError(`${p.title} has no folder in oneroof yet.`)
      await openPreview(p.folderPath)
      const s = await waitForPreview(p.folderPath, 45_000)
      return describePreview(s, p.title)
    }
  },
  {
    name: 'get_preview',
    description:
      'Check the live preview: whether the project is running, its address, recent errors from the terminal and from the page (like a failed build or a JavaScript error), and the last lines of output. Use it after editing to see whether the change worked.',
    inputSchema: { type: 'object', properties: { project: projectArg } },
    run: async (a) => {
      const p = a.project ? await findProject(a.project) : null
      const s = previewState(p?.folderPath)
      if (!s) return 'No preview is open. Use open_preview first.'
      return describePreview(s, p?.title ?? s.name, true)
    }
  },
  {
    name: 'get_selection',
    description:
      'Get what the user last circled in oneroof\'s live preview with Point and change: their request in their own words, a picture of the area, and the page elements inside the circle with their text, styles and (when known) source file and line. Use it when the user says things like "this", "the thing I circled" or "what I pointed at".',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const s = latestSelection()
      if (!s)
        return "The user hasn't circled anything yet. Ask them to press Point in oneroof's preview (or hold Ctrl+Alt over it) and circle what they mean."
      const pic = s.imagePath ? selectionImage(s.imagePath) : null
      const text = [
        `Circled ${ago(s.at)}.`,
        selectionPrompt(s).replace(
          /^Picture of the area I circled: .*$/m,
          pic ? 'The picture of the area I circled is attached.' : ''
        )
      ].join('\n')
      return { text, images: pic ? [pic] : [] }
    }
  },
  {
    name: 'look_at_preview',
    description:
      "Take a picture of the project running in oneroof's preview, the way a visitor sees it, so you can check how a change looks. Pick the device width, and optionally a piece of text or a CSS selector to zoom in on, or a part of the page. Call it after a visual change to check your work, and fix what looks wrong before telling the user you're done. Pictures use some of the user's AI plan, so zoom in with find when you can.",
    inputSchema: {
      type: 'object',
      properties: {
        project: projectArg,
        device: {
          type: 'string',
          enum: ['desktop', 'phone'],
          description: 'Default desktop (1280px wide)'
        },
        find: {
          type: 'string',
          description:
            'Text on the page or a CSS selector to zoom in on, like "Pricing" or "#signup"'
        },
        part: {
          type: 'string',
          enum: ['top', 'middle', 'bottom', 'whole'],
          description: 'Default top'
        }
      }
    },
    run: async (a) => {
      const p = a.project ? await findProject(a.project) : null
      let s = previewState(p?.folderPath)
      if (!s && p?.folderPath) {
        await openPreview(p.folderPath)
        s = await waitForPreview(p.folderPath, 45_000)
      }
      if (!s) return 'No preview is open. Use open_preview first.'
      if (s.status !== 'running' || !s.url) return describePreview(s, p?.title ?? s.name)
      const part = typeof a.part === 'string' ? a.part : 'top'
      const look = await lookAtPreview({
        url: s.url,
        device: a.device === 'phone' ? 'phone' : 'desktop',
        find: typeof a.find === 'string' ? a.find : undefined,
        scroll: part === 'middle' || part === 'bottom' ? part : 'top',
        wholePage: part === 'whole'
      })
      const text = [
        look.note,
        look.errors.length
          ? `Errors the page printed while loading:\n${look.errors.join('\n')}`
          : null
      ]
        .filter(Boolean)
        .join('\n\n')
      return { text, images: [look.image] }
    }
  },
  {
    name: 'rollback',
    description:
      "Put the previous working version of a project's website (Vercel) or backend (Render) back online. The next put_online makes the newest live again. The user approves this in oneroof.",
    inputSchema: {
      type: 'object',
      properties: { project: projectArg, part: { type: 'string', enum: ['website', 'backend'] } },
      required: ['project', 'part']
    },
    run: async (a, client) => {
      const p = await findProject(a.project)
      const part = a.part === 'backend' ? 'backend' : 'website'
      const id = part === 'website' ? p.vercelProjectId : p.renderServiceId
      if (!id) throw new ToolError(`${p.title} has no ${part} online.`)
      const ok = await approve(
        client,
        `roll back the ${part} of "${p.title}"`,
        'The previous working version goes live again.'
      )
      if (!ok) throw new ToolError('The user said no in oneroof. Nothing was changed.')
      const r = part === 'website' ? await rollbackVercel(id) : await rollbackRender(id)
      return `The ${part} version from ${new Date(r.createdAt).toISOString()}${r.commitMessage ? ` ("${r.commitMessage}")` : ''} is going live.`
    }
  },
  {
    name: 'set_key',
    description:
      "Add or change a key (environment variable) in the project's .env, then send it online and redeploy if the project has a Secrets block. The user approves this in oneroof.",
    inputSchema: {
      type: 'object',
      properties: {
        project: projectArg,
        name: {
          type: 'string',
          description: 'Key name, letters, numbers and _ only, like STRIPE_KEY'
        },
        value: { type: 'string' },
        send_online: {
          type: 'boolean',
          description: 'Also send it to Vercel/Render and redeploy (default true)'
        }
      },
      required: ['project', 'name', 'value']
    },
    run: async (a, client) => {
      const p = await findProject(a.project)
      const name = String(a.name ?? '')
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
        throw new ToolError('Key names use letters, numbers and _ only, like STRIPE_KEY.')
      if (!p.folderPath) throw new ToolError(`${p.title} has no folder.`)
      const online = a.send_online !== false && !!p.hasSecrets && p.status !== 'github'
      // The value is never shown in the prompt or written to any log
      const ok = await approve(
        client,
        `set the key ${name} in "${p.title}"`,
        online
          ? 'It goes into the .env file, then online with a redeploy.'
          : 'It goes into the .env file.'
      )
      if (!ok) throw new ToolError('The user said no in oneroof. Nothing was changed.')
      setSecret(p.folderPath, name, String(a.value ?? ''))
      if (!online)
        return `${name} saved to the .env file${p.hasSecrets ? '' : '. Add a Secrets block in oneroof to send keys online'}.`
      return `${name} saved. ${await runChecklist(p)}`
    }
  }
]

// ───────────── The endpoint (JSON-RPC over HTTP, as MCP specifies) ─────────────

type RpcRequest = {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

const rpcResult = (id: RpcRequest['id'], result: unknown): unknown => ({
  jsonrpc: '2.0',
  id,
  result
})
const rpcError = (id: RpcRequest['id'], code: number, message: string): unknown => ({
  jsonrpc: '2.0',
  id: id ?? null,
  error: { code, message }
})

async function handle(
  msg: RpcRequest,
  sessionId: string | undefined,
  setSession: (id: string) => void
): Promise<unknown | null> {
  const isNotification = msg.id === undefined || msg.id === null
  const client = (sessionId && sessions.get(sessionId)) || ''
  switch (msg.method) {
    case 'initialize': {
      const id = randomBytes(16).toString('hex')
      const info = msg.params?.clientInfo as { name?: string } | undefined
      sessions.set(id, info?.name ?? '')
      setSession(id)
      const asked = msg.params?.protocolVersion
      return rpcResult(msg.id, {
        protocolVersion: typeof asked === 'string' ? asked : PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'oneroof', version: app.getVersion() },
        instructions:
          "oneroof puts projects online: code on GitHub, websites on Vercel, backends on Render, using the user's own accounts. Use list_projects first. put_online saves and deploys (or updates) a project; add_project puts a new folder online. While you build or edit a website, call open_preview so the user can watch it live in oneroof, get_preview to check for errors after each change, and look_at_preview to see how it looks before you say you're done. When the user talks about something they circled or pointed at, call get_selection. Changes online need the user's approval in oneroof."
      })
    }
    case 'ping':
      return isNotification ? null : rpcResult(msg.id, {})
    case 'tools/list':
      return rpcResult(msg.id, {
        tools: TOOLS.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema
        }))
      })
    case 'tools/call': {
      const name = msg.params?.name
      const tool = TOOLS.find((t) => t.name === name)
      if (!tool) return rpcError(msg.id, -32602, `Unknown tool: ${String(name)}`)
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>
      try {
        const out = await tool.run(args, client)
        const o: ToolOutput = typeof out === 'string' ? { text: out } : out
        return rpcResult(msg.id, {
          content: [
            { type: 'text', text: o.text },
            ...(o.images ?? []).map((i) => ({ type: 'image', data: i.data, mimeType: i.mimeType }))
          ]
        })
      } catch (err) {
        const text = err instanceof Error ? err.message : 'Something went wrong'
        return rpcResult(msg.id, { content: [{ type: 'text', text }], isError: true })
      }
    }
    default:
      if (isNotification) return null // notifications/initialized and friends: nothing to answer
      return rpcError(msg.id, -32601, `Method not found: ${String(msg.method)}`)
  }
}

function sameToken(given: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(config.token)
  return a.length === b.length && timingSafeEqual(a, b)
}

function reply(
  res: ServerResponse,
  status: number,
  body?: unknown,
  headers: Record<string, string> = {}
): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(body === undefined ? '' : JSON.stringify(body))
}

function onRequest(req: IncomingMessage, res: ServerResponse): void {
  const host = (req.headers.host ?? '').toLowerCase()
  const port = (server?.address() as { port?: number } | null)?.port
  const hostOk = host === `127.0.0.1:${port}` || host === `localhost:${port}`
  if (!hostOk) return reply(res, 403, rpcError(null, -32000, 'Not allowed'))
  if (req.headers.origin)
    return reply(res, 403, rpcError(null, -32000, 'Not allowed from a web page'))
  const auth = req.headers.authorization ?? ''
  if (!auth.startsWith('Bearer ') || !sameToken(auth.slice(7))) {
    return reply(res, 401, rpcError(null, -32000, 'Wrong or missing key'))
  }
  if (req.url !== '/mcp') return reply(res, 404, rpcError(null, -32000, 'Not found'))
  if (req.method !== 'POST')
    return reply(res, 405, rpcError(null, -32000, 'Use POST'), { allow: 'POST' })

  let size = 0
  const chunks: Buffer[] = []
  req.on('data', (c: Buffer) => {
    size += c.length
    if (size > 1_000_000) req.destroy()
    else chunks.push(c)
  })
  req.on('end', () => {
    let body: RpcRequest | RpcRequest[]
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      return reply(res, 400, rpcError(null, -32700, 'Not valid JSON'))
    }
    const incoming = req.headers['mcp-session-id']
    let sessionId = Array.isArray(incoming) ? incoming[0] : incoming
    const headers: Record<string, string> = {}
    const setSession = (id: string): void => {
      sessionId = id
      headers['mcp-session-id'] = id
    }
    const list = Array.isArray(body) ? body : [body]
    void Promise.all(list.map((m) => handle(m, sessionId, setSession))).then((out) => {
      const answers = out.filter((x) => x !== null)
      if (answers.length === 0) return reply(res, 202, undefined, headers)
      reply(res, 200, Array.isArray(body) ? answers : answers[0], headers)
    })
  })
}

function start(): void {
  if (server || !config.enabled) return
  const s = createServer(onRequest)
  s.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE' && s.listening === false) {
      s.listen(0, '127.0.0.1') // taken: any free port; the bridge reads it from mcp.json
    } else {
      console.error('[mcp] server error', err)
    }
  })
  s.on('listening', () => {
    const port = (s.address() as { port: number }).port
    if (port !== config.port) {
      config = { ...config, port }
      saveConfig()
    }
  })
  s.listen(config.port || DEFAULT_PORT, '127.0.0.1')
  server = s
}

function stop(): void {
  server?.close()
  server = null
  sessions.clear()
}

// ───────────── Settings: switch it on, and how to connect each editor ─────────────

function bridgePath(): string {
  const appPath = app.getAppPath()
  const root = appPath.endsWith('app.asar')
    ? appPath.replace(/app\.asar$/, 'app.asar.unpacked')
    : appPath
  return join(root, 'resources', 'mcp-bridge.cjs')
}

function editorConfigs(): { claudeDesktop: string; cursor: string; claudeCode: string } {
  const command = process.execPath
  const args = [bridgePath(), app.getPath('userData')]
  const server = { command, args, env: { ELECTRON_RUN_AS_NODE: '1' } }
  const json = JSON.stringify({ mcpServers: { oneroof: server } }, null, 2)
  const q = (s: string): string => `"${s}"`
  return {
    claudeDesktop: json,
    cursor: json,
    claudeCode: `claude mcp add --scope user oneroof -e ELECTRON_RUN_AS_NODE=1 -- ${[command, ...args].map(q).join(' ')}`
  }
}

const publicState = (): {
  enabled: boolean
  port: number
  configs: ReturnType<typeof editorConfigs>
  packaged: boolean
} => ({
  enabled: config.enabled,
  port: config.port,
  configs: editorConfigs(),
  packaged: app.isPackaged
})

// How an AI editor starts oneroof's bridge (used by the Claude panel)
export function mcpBridgeServer(): {
  command: string
  args: string[]
  env: Record<string, string>
} {
  return {
    command: process.execPath,
    args: [bridgePath(), app.getPath('userData')],
    env: { ELECTRON_RUN_AS_NODE: '1' }
  }
}

// The Claude panel needs the endpoint running. It stays on this computer and
// keeps asking before anything that changes something online.
export function turnOnMcp(): void {
  if (config.enabled && server) return
  config = { ...config, enabled: true }
  saveConfig()
  start()
}

export function setupMcp(): void {
  config = loadConfig()
  saveConfig() // makes sure a key exists for the bridge
  start()
  app.on('will-quit', stop)
}

export function registerMcpIpc(): void {
  ipcMain.handle('mcp:get', () => publicState())
  const desktop = (e: unknown): DesktopEditor => (e === 'cursor' ? 'cursor' : 'claudeDesktop')
  ipcMain.handle('mcp:editor-status', (_e, editor: unknown) =>
    editorStatus(desktop(editor), app.getPath('userData'))
  )
  ipcMain.handle('mcp:add-to-editor', (_e, editor: unknown) =>
    addToEditor(
      desktop(editor),
      {
        command: process.execPath,
        args: [bridgePath(), app.getPath('userData')],
        env: { ELECTRON_RUN_AS_NODE: '1' }
      },
      app.getPath('userData')
    )
  )
  ipcMain.handle('mcp:claude-code-status', () => claudeCodeStatus(app.getPath('userData')))
  ipcMain.handle('mcp:add-to-claude-code', () =>
    addToClaudeCode(
      process.execPath,
      [bridgePath(), app.getPath('userData')],
      app.getPath('userData')
    )
  )
  ipcMain.handle('mcp:set-enabled', (_e, on: unknown) => {
    config = { ...config, enabled: on === true }
    saveConfig()
    if (config.enabled) start()
    else stop()
    return publicState()
  })
  // A new key: the bridge rereads it and retries, so connected editors keep working;
  // only something calling the endpoint directly with the old key is shut out
  ipcMain.handle('mcp:regenerate', () => {
    config = { ...config, token: newToken() }
    saveConfig()
    sessions.clear()
    trusted.clear()
    return publicState()
  })
}
