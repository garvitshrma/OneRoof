import { ElectronAPI } from '@electron-toolkit/preload'

// What the deploy doctor found (see src/main/deploy-rules.ts)
type DeployDiagnosis = {
  id: string
  title: string
  explain: string
  fix?: { kind: string; name?: string }
  fixLabel?: string
  where?: string
  details: string
}

// A terminal tab (src/main/terminal.ts)
type TerminalTab = {
  id: string
  shell: string
  label: string
  running: boolean
  exitCode: number | null
}

type ClaudePanelStatus = {
  found: boolean
  where?: string
  running: boolean
  folder: string | null
  others: number
}

// The person's Claude account, as Claude Code reports it (src/main/claude-panel.ts)
type ClaudeAccount = {
  installed: boolean
  signedIn: boolean
  method?: string
  email?: string
  plan?: string
  error?: string
}

type ClaudeUsage = {
  model?: string
  effort?: string
  fiveHour?: { percent: number; resetsAt?: number }
  week?: { percent: number; resetsAt?: number }
  context?: number
  at: number
}

// The Changes panel (see src/main/changes.ts)
type ChangedFile = {
  path: string
  kind: 'added' | 'changed' | 'removed'
  added: number
  removed: number
  binary?: boolean
  secret?: boolean
}
type FileVersions = {
  path: string
  kind: ChangedFile['kind']
  before: string | null
  after: string | null
  binary?: boolean
  secret?: boolean
  tooBig?: boolean
}

type UpdateInfo = {
  state: 'idle' | 'checking' | 'none' | 'downloading' | 'ready' | 'error'
  version?: string // the new version (downloading, ready)
  percent?: number
  message?: string // error, in words for a person
  checkedAt?: number
}

type FolderInfo = {
  folderPath: string
  projectName: string
  isGitRepo: boolean
}

type GithubUser = {
  login: string
  name: string | null
  avatarUrl: string
}

type PushRequest = {
  nodeId: string
  folderPath: string
  repoName: string
  description?: string
  visibility: 'private' | 'public'
  message?: string
  noteByOneroof?: boolean
}

type PushResult = {
  repoUrl: string
  fullName: string
  filesChanged: number
  branch: string
  commitSha: string
  message?: string
  messageNote?: string
}

type SavedCanvas = {
  version: number
  nodes: unknown[]
  edges: unknown[]
  viewport?: { x: number; y: number; zoom: number }
}

type AiSettings = {
  provider: string
  baseUrl: string
  model: string
  hasKey: boolean
  providers: Array<{ id: string; label: string; baseUrl: string }>
}
type RenderService = {
  id: string
  name: string
  type: string
  repo: string | null
  rootDir: string
  url: string | null
  plan: string | null
  dashboardUrl: string | null
}
type SecretsReport = {
  files: string[]
  keys: Array<{
    key: string
    isPublic: boolean
    warning?: string
    status: 'synced' | 'missing' | 'changed' | 'on-vercel' | 'local'
    file: string
    readableOnVercel?: boolean
  }>
  vercelOnly: string[]
  vercelError?: string
}

type ProjectScan = {
  name: string
  isGitRepo: boolean
  website: { framework: string; rootDir: string } | null
  websiteElsewhere: string | null
  backend: {
    rootDir: string
    runtime: 'node' | 'python'
    buildCommand: string
    startCommand: string
    framework: string
  } | null
  keyCount: number
  appKind: string | null
  remote: { owner: string; repo: string } | null
}
type ExistingOnline = {
  vercel?: { id: string; name: string; url: string } | null
  render?: { id: string; name: string; url: string | null } | null
}

type McpState = {
  enabled: boolean
  port: number
  packaged: boolean
  configs: { claudeDesktop: string; cursor: string; claudeCode: string }
}
type ClaudeCodeStatus = {
  found: boolean
  added: boolean
  connected: boolean
  pointsHere: boolean
  restart?: boolean
  error?: string
}
type PreviewView = {
  folder: string
  name: string
  status:
    | 'idle'
    | 'needs-node'
    | 'installing-node'
    | 'installing'
    | 'starting'
    | 'running'
    | 'error'
    | 'stopped'
  mode: 'dev' | 'start' | 'static' | 'desktop' | null
  url: string | null
  note: string | null
  error: string | null
  errors: string[]
  log: string[]
  node: { source: 'system' | 'oneroof'; version?: string } | null
  // The preview doctor (src/main/preview-rules.ts)
  diagnosis: {
    id: string
    title: string
    explain: string
    fix?: {
      kind:
        'install-package' | 'npm-install' | 'ask-key' | 'ask-claude' | 'pip-install' | 'npm-rebuild'
      name?: string
    }
    fixLabel?: string
    where?: string
  } | null
  // The project's backend (Django, Flask, FastAPI, Node), running next to the site
  backend: {
    framework: string
    folder: string
    status:
      | 'idle'
      | 'needs-python'
      | 'needs-node'
      | 'installing'
      | 'starting'
      | 'running'
      | 'error'
      | 'stopped'
    url: string | null
    note: string | null
    error: string | null
  } | null
}
type QuickToMain =
  | { type: 'ask'; text: string; canvasId?: string }
  | { type: 'ai-decide'; itemId: string; approve: boolean }
  | { type: 'focus'; canvasId?: string; blockId?: string }
  | { type: 'open-ai' }
  | { type: 'feedback' }
  | { type: 'add-folder'; folderPath: string; goOnline: boolean }
type QuickSettings = { shortcut: string; label: string; pill: boolean; sound: boolean }
type QuickState = {
  ai?: {
    canvasId: string
    project: string
    thinking: boolean
    question?: string
    reply?: {
      itemId: string
      text: string
      error?: boolean
      plan?: {
        state: string
        approved: boolean
        steps: Array<{ label: string; status: string; error?: string }>
      }
    }
  }
  projects: Array<{
    codeId: string
    canvasId?: string
    folderPath?: string
    vercelProjectId?: string
    renderServiceId?: string
    websiteBlockId?: string
    backendBlockId?: string
    hasSecrets?: boolean
    title: string
    status: 'online' | 'offline' | 'github' | 'busy'
    label: string
    website?: string
    progress?: {
      index: number
      total: number
      step: string
      live?: string
      state: 'running' | 'error' | 'done'
      error?: string
    }
  }>
}

type QuickProject = QuickState['projects'][number]
type CanvasMeta = { name?: string; summary?: QuickProject[] }
type CanvasList = {
  items: Array<{ id: string; name: string; updatedAt: number; summary?: QuickProject[] }>
  open: string[]
  active: string | null
}

declare global {
  interface Window {
    electron: ElectronAPI
    oneroof: {
      accounts: {
        onChanged: (
          callback: (service: 'github' | 'vercel' | 'render' | 'claude') => void
        ) => () => void
      }
      changes: {
        list: (folder: string) => Promise<{ noGit: boolean; files: ChangedFile[] }>
        file: (folder: string, path: string) => Promise<FileVersions>
        save: (folder: string, path: string, text: string) => Promise<void>
        undo: (folder: string, path: string) => Promise<void>
        openInEditor: (folder: string, path: string) => Promise<string>
        askClaude: (folder: string, path: string, question?: string) => Promise<void>
      }
      pickFolder: () => Promise<FolderInfo | null>
      folderInfo: (
        folderPath: string
      ) => Promise<{ exists: boolean; isGitRepo: boolean; allowed: boolean }>
      canvas: {
        list: () => Promise<CanvasList>
        load: (id: string) => Promise<SavedCanvas | null>
        create: (name: string) => Promise<{ id: string; name: string }>
        setTabs: (tabs: { open: string[]; active: string | null }) => Promise<void>
        rename: (id: string, name: string) => Promise<void>
        remove: (id: string) => Promise<void>
        save: (id: string, canvas: SavedCanvas, meta?: CanvasMeta) => Promise<void>
        saveNow: (id: string, canvas: SavedCanvas, meta?: CanvasMeta) => void
      }
      ai: {
        getSettings: () => Promise<AiSettings>
        saveSettings: (settings: {
          provider?: string
          baseUrl?: string
          model?: string
        }) => Promise<void>
        setKey: (key: string) => Promise<string[]>
        clearKey: () => Promise<void>
        listModels: () => Promise<string[]>
        plan: (request: {
          system: string
          messages: Array<{ role: 'user' | 'assistant'; content: string }>
          tools: Array<{ name: string; description: string; inputSchema: unknown }>
          takenIds: string[]
        }) => Promise<{
          text: string
          steps: Array<{ name: string; input: Record<string, unknown> }>
          rounds: number
          finish: string
        }>
      }
      project: {
        scan: (folderPath: string) => Promise<ProjectScan>
        findExisting: (repoFullName: string) => Promise<ExistingOnline>
      }
      terminal: {
        shells: () => Promise<Array<{ id: string; label: string; default: boolean }>>
        list: (folder: string) => Promise<TerminalTab[]>
        open: (
          folder: string,
          shell: string | undefined,
          cols: number,
          rows: number
        ) => Promise<TerminalTab>
        restart: (id: string, cols: number, rows: number) => Promise<TerminalTab | null>
        close: (id: string) => Promise<void>
        buffer: (id: string) => Promise<string>
        write: (id: string, data: string) => void
        resize: (id: string, cols: number, rows: number) => void
        // data: { id, data }; exit: { id, code }; closed: { id }
        on: (event: 'data' | 'exit' | 'closed', callback: (payload: unknown) => void) => () => void
      }
      claude: {
        status: (folder?: string) => Promise<ClaudePanelStatus>
        buffer: (folder: string) => Promise<string>
        start: (
          folder: string,
          cols: number,
          rows: number,
          prompt?: string
        ) => Promise<ClaudePanelStatus>
        stop: (folder: string) => Promise<void>
        write: (folder: string, data: string) => void
        resize: (folder: string, cols: number, rows: number) => void
        prompt: (folder: string, text: string) => Promise<void>
        install: () => Promise<{ ok: boolean; error?: string }>
        installPage: () => Promise<void>
        saveImage: (bytes: Uint8Array, ext: string) => Promise<string>
        account: () => Promise<ClaudeAccount>
        usage: (folder: string) => Promise<ClaudeUsage | null>
        signIn: () => Promise<ClaudeAccount>
        cancelSignIn: () => Promise<void>
        signOut: () => Promise<ClaudeAccount>
        // data: { folder, data }; exit: { folder, code }; started and open: { folder }
        on: (
          event: 'data' | 'exit' | 'open' | 'started' | 'install-progress',
          callback: (payload: unknown) => void
        ) => () => void
      }
      updates: {
        get: () => Promise<UpdateInfo & { appVersion: string; packaged: boolean }>
        check: () => Promise<UpdateInfo>
        install: () => void
        onState: (callback: (state: UpdateInfo) => void) => () => void
      }
      app: {
        getCountMe: () => Promise<boolean>
        setCountMe: (on: boolean) => Promise<boolean>
        feedback: () => void
        sendFeedback: (req: {
          kind: 'problem' | 'idea' | 'love' | 'other'
          title: string
          text: string
          withDetails: boolean
        }) => Promise<{ url: string; number: number }>
        feedbackDetails: () => Promise<string>
        openIssue: (url: string) => void
        setTheme: (theme: 'dark' | 'light') => void
        // "Start fresh" moves everything into a backup and restarts; restore brings it back
        resetInfo: () => Promise<{ canRestore: boolean; since?: number | null; packaged?: boolean }>
        reset: () => Promise<void>
        restore: () => Promise<void>
      }
      preview: {
        open: (folderPath: string) => Promise<unknown>
        get: () => Promise<PreviewView | null>
        action: (a: { type: string }) => void
        // Point and change: draw on the preview; null when cancelled
        point: () => Promise<
          | { ok: true; request: string; summary: string; files: string[] }
          | { ok: false; request: string; error: string }
          | null
        >
        fix: (value?: string) => Promise<{ ok: boolean; message: string }>
        cancelPoint: () => void
        undoPoint: () => Promise<string[]>
        pointWith: (next?: 'oneroof' | 'claude') => Promise<'oneroof' | 'claude'>
        holdAudio: (audio: Uint8Array, mime: string) => Promise<void>
        onHold: (callback: (on: boolean) => void) => () => void
        onPointResult: (
          callback: (
            r:
              | { ok: true; request: string; summary: string; files: string[] }
              | { ok: false; request: string; error: string }
              | null
          ) => void
        ) => () => void
        setRect: (r: { x: number; y: number; width: number; height: number } | null) => void
        setZoom: (factor: number) => void
        setPhone: (on: boolean) => void
        page: () => Promise<string | null>
        inApp: (webContentsId: number | null) => void
        onShowHere: (callback: () => void) => () => void
        go: (
          text: string
        ) => Promise<{ ok: boolean; message?: string; url?: string; external?: boolean }>
        onPage: (callback: (url: string) => void) => () => void
        onState: (callback: (state: PreviewView | null) => void) => () => void
      }
      mcp: {
        get: () => Promise<McpState>
        setEnabled: (on: boolean) => Promise<McpState>
        regenerate: () => Promise<McpState>
        claudeCodeStatus: () => Promise<ClaudeCodeStatus>
        addToClaudeCode: () => Promise<ClaudeCodeStatus>
        editorStatus: (editor: 'claudeDesktop' | 'cursor') => Promise<ClaudeCodeStatus>
        addToEditor: (editor: 'claudeDesktop' | 'cursor') => Promise<ClaudeCodeStatus>
      }
      quick: {
        open: () => void
        hide: () => void
        openMain: () => void
        quit: () => void
        resize: (height: number, width?: number) => void
        keepOpen: (on: boolean) => void
        onKeepOpen: (callback: (on: boolean) => void) => () => void
        onPreview: (callback: (req: { folder: string }) => void) => () => void
        publish: (state: QuickState) => void
        getState: () => Promise<QuickState | null>
        put: (req: { codeId: string; message?: string; canvasId?: string }) => void
        toMain: (msg: QuickToMain) => void
        onCommand: (callback: (cmd: QuickToMain) => void) => () => void
        getSettings: () => Promise<QuickSettings>
        setSettings: (next: {
          shortcut?: string
          pill?: boolean
          sound?: boolean
        }) => Promise<QuickSettings>
        onState: (callback: (state: QuickState) => void) => () => void
        onShown: (
          callback: (info: { via: 'shortcut' | 'hover' | 'tray' | 'click' }) => void
        ) => () => void
        onHidden: (callback: () => void) => () => void
        onBlub: (callback: () => void) => () => void
        onPut: (
          callback: (req: { codeId: string; message?: string; canvasId?: string }) => void
        ) => () => void
      }
      wiring: {
        detect: (folderPath: string) => Promise<{
          mode: 'env' | 'proxy'
          envKey: string | null
          framework: string
        }>
        writeProxy: (folderPath: string, backendUrl: string) => Promise<{ changed: boolean }>
        setVercelEnv: (projectId: string, key: string, backendUrl: string) => Promise<void>
      }
      render: {
        getUser: () => Promise<{ name: string; ownerId: string } | null>
        setKey: (key: string) => Promise<{ name: string; ownerId?: string }>
        signOut: () => Promise<void>
        // Opens Render's key page; resolves with the account once a copied key is saved
        openKeys: () => Promise<{ name: string; ownerId?: string } | null>
        stopWatching: () => Promise<void>
        listServices: () => Promise<RenderService[]>
        getService: (serviceId: string) => Promise<RenderService>
        findService: (name: string) => Promise<RenderService | null>
        latestDeploy: (serviceId: string) => Promise<{
          id: string
          status: string
          createdAt: number
          commitMessage: string | null
          commitSha: string | null
        } | null>
        deploy: (serviceId: string) => Promise<{ id: string | null }>
        rollback: (
          serviceId: string
        ) => Promise<{ createdAt: number; commitMessage: string | null }>
        detect: (folderPath: string) => Promise<{
          rootDir: string
          runtime: 'node' | 'python' | null
          buildCommand: string
          startCommand: string
        }>
        writeBlueprint: (input: {
          folderPath: string
          name: string
          rootDir: string
          runtime: 'node' | 'python'
          buildCommand: string
          startCommand: string
        }) => Promise<void>
        openBlueprint: (repoUrl: string) => Promise<void>
      }
      secrets: {
        scan: (folder: string, projectId?: string) => Promise<SecretsReport>
        sync: (folder: string, projectId: string, keys?: string[]) => Promise<number>
        set: (folder: string, key: string, value: string) => Promise<void>
        remove: (
          folder: string | null,
          key: string,
          where: { local: boolean; vercelProjectId?: string }
        ) => Promise<void>
      }
      vercel: {
        getUser: () => Promise<{ username: string } | null>
        startSignIn: () => Promise<{ ok: true }>
        finishSignIn: () => Promise<{ username: string } | null>
        cancelSignIn: () => Promise<void>
        signOut: () => Promise<void>
        deploy: (request: {
          nodeId: string
          projectName: string
          repoFullName: string
          branch?: string
          commitSha?: string
          folder?: string
          rootDirectory?: string
        }) => Promise<{ projectId: string; projectName: string; url: string }>
        diagnosis: (nodeId: string) => Promise<DeployDiagnosis | null>
        fix: (
          nodeId: string,
          value?: string
        ) => Promise<{ next: 'deploy' | 'push'; done: string; commitMessage?: string }>
        openGithubAccess: () => Promise<void>
        rollback: (projectId: string) => Promise<{ createdAt: number; commitMessage?: string }>
        isBehind: (projectId: string) => Promise<boolean>
        findForRepo: (
          repoFullName: string
        ) => Promise<{ id: string; name: string; url: string } | null>
        latestDeployment: (projectId: string) => Promise<{
          id: string
          state: 'QUEUED' | 'INITIALIZING' | 'BUILDING' | 'READY' | 'ERROR' | 'CANCELED'
          createdAt: number
          commitMessage?: string
          commitSha?: string
          logs: string[]
        } | null>
        onDeployProgress: (
          callback: (update: { nodeId: string; message: string; logs?: string[] }) => void
        ) => () => void
      }
      github: {
        getUser: () => Promise<GithubUser | null>
        startSignIn: () => Promise<{ userCode: string }>
        finishSignIn: () => Promise<GithubUser | null>
        cancelSignIn: () => Promise<void>
        signOut: () => Promise<void>
        signedOutReason: () => Promise<string | null>
        push: (request: PushRequest) => Promise<PushResult>
        getCredit: () => Promise<boolean>
        setCredit: (on: boolean) => Promise<boolean>
        suggestMessage: (
          folderPath: string
        ) => Promise<{ message: string; files: number; by?: 'ai' | 'rules'; why?: string }>
        onPushProgress: (
          callback: (update: { nodeId: string; message: string }) => void
        ) => () => void
      }
    }
  }
}
