import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

type UpdateInfo = {
  state: 'idle' | 'checking' | 'none' | 'downloading' | 'ready' | 'error'
  version?: string // the new version (downloading, ready)
  percent?: number
  message?: string // error, in words for a person
  checkedAt?: number
}

// Custom APIs for renderer
const api = {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  folderInfo: (folderPath: string) => ipcRenderer.invoke('folder:info', folderPath),
  canvas: {
    list: () => ipcRenderer.invoke('canvas:list'),
    load: (id: string) => ipcRenderer.invoke('canvas:load', id),
    create: (name: string) => ipcRenderer.invoke('canvas:create', name),
    setTabs: (tabs: { open: string[]; active: string | null }) =>
      ipcRenderer.invoke('canvas:set-tabs', tabs),
    rename: (id: string, name: string) => ipcRenderer.invoke('canvas:rename', id, name),
    remove: (id: string) => ipcRenderer.invoke('canvas:delete', id),
    save: (id: string, canvas: unknown, meta?: { name?: string; summary?: unknown[] }) =>
      ipcRenderer.invoke('canvas:save', id, canvas, meta),
    saveNow: (id: string, canvas: unknown, meta?: { name?: string; summary?: unknown[] }) =>
      ipcRenderer.send('canvas:save-now', id, canvas, meta)
  },
  secrets: {
    scan: (folder: string, projectId?: string) =>
      ipcRenderer.invoke('secrets:scan', folder, projectId),
    sync: (folder: string, projectId: string, keys?: string[]) =>
      ipcRenderer.invoke('secrets:sync', folder, projectId, keys),
    set: (folder: string, key: string, value: string) =>
      ipcRenderer.invoke('secrets:set', folder, key, value),
    remove: (folder: string | null, key: string, where: unknown) =>
      ipcRenderer.invoke('secrets:remove', folder, key, where)
  },
  ai: {
    getSettings: () => ipcRenderer.invoke('ai:get-settings'),
    saveSettings: (settings: unknown) => ipcRenderer.invoke('ai:save-settings', settings),
    setKey: (key: string) => ipcRenderer.invoke('ai:set-key', key),
    clearKey: () => ipcRenderer.invoke('ai:clear-key'),
    listModels: () => ipcRenderer.invoke('ai:list-models'),
    plan: (request: unknown) => ipcRenderer.invoke('ai:plan', request)
  },
  wiring: {
    detect: (folderPath: string) => ipcRenderer.invoke('wiring:detect', folderPath),
    writeProxy: (folderPath: string, backendUrl: string) =>
      ipcRenderer.invoke('wiring:write-proxy', folderPath, backendUrl),
    setVercelEnv: (projectId: string, key: string, backendUrl: string) =>
      ipcRenderer.invoke('wiring:set-vercel-env', projectId, key, backendUrl)
  },
  // oneroof's own updates (see src/main/updater.ts)
  // The terminal: the person's own shell, in their project folder (several per project)
  terminal: {
    shells: () => ipcRenderer.invoke('terminal:shells'),
    list: (folder: string) => ipcRenderer.invoke('terminal:list', folder),
    open: (folder: string, shell: string | undefined, cols: number, rows: number) =>
      ipcRenderer.invoke('terminal:open', folder, shell, cols, rows),
    restart: (id: string, cols: number, rows: number) =>
      ipcRenderer.invoke('terminal:restart', id, cols, rows),
    close: (id: string) => ipcRenderer.invoke('terminal:close', id),
    buffer: (id: string) => ipcRenderer.invoke('terminal:buffer', id),
    write: (id: string, data: string) => ipcRenderer.send('terminal:write', id, data),
    resize: (id: string, cols: number, rows: number) =>
      ipcRenderer.send('terminal:resize', id, cols, rows),
    on: (event: 'data' | 'exit' | 'closed', callback: (payload: unknown) => void): (() => void) => {
      const channel = `terminal:${event}`
      const listener = (_e: Electron.IpcRendererEvent, payload: unknown): void => callback(payload)
      ipcRenderer.on(channel, listener)
      return () => ipcRenderer.removeListener(channel, listener)
    }
  },
  // The Claude panel: the person's own Claude Code, running in their project
  claude: {
    // Every call names the project: each project has its own Claude
    status: (folder?: string) => ipcRenderer.invoke('claude:status', folder),
    buffer: (folder: string) => ipcRenderer.invoke('claude:buffer', folder),
    start: (folder: string, cols: number, rows: number, prompt?: string) =>
      ipcRenderer.invoke('claude:start', folder, cols, rows, prompt),
    stop: (folder: string) => ipcRenderer.invoke('claude:stop', folder),
    write: (folder: string, data: string) => ipcRenderer.send('claude:write', folder, data),
    resize: (folder: string, cols: number, rows: number) =>
      ipcRenderer.send('claude:resize', folder, cols, rows),
    prompt: (folder: string, text: string) => ipcRenderer.invoke('claude:prompt', folder, text),
    install: () => ipcRenderer.invoke('claude:install'),
    // A pasted or dropped picture, saved for Claude to read; gives back its path
    saveImage: (bytes: Uint8Array, ext: string) =>
      ipcRenderer.invoke('claude:save-image', bytes, ext),
    installPage: () => ipcRenderer.invoke('claude:install-page'),
    // The person's Claude account, read from Claude Code itself (claude auth status)
    account: () => ipcRenderer.invoke('claude:account'),
    // Model, effort and plan usage, from Claude Code's status line (null until its first turn)
    usage: (folder: string) => ipcRenderer.invoke('claude:usage', folder),
    signIn: () => ipcRenderer.invoke('claude:sign-in'),
    cancelSignIn: () => ipcRenderer.invoke('claude:cancel-sign-in'),
    signOut: () => ipcRenderer.invoke('claude:sign-out'),
    on: (
      event: 'data' | 'exit' | 'open' | 'started' | 'install-progress',
      callback: (payload: unknown) => void
    ): (() => void) => {
      const channel = `claude:${event}`
      const listener = (_e: Electron.IpcRendererEvent, payload: unknown): void => callback(payload)
      ipcRenderer.on(channel, listener)
      return () => ipcRenderer.removeListener(channel, listener)
    }
  },
  // Someone signed in or out of GitHub, Vercel or Render (in any window)
  accounts: {
    onChanged: (callback: (service: 'github' | 'vercel' | 'render' | 'claude') => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        service: 'github' | 'vercel' | 'render' | 'claude'
      ): void => callback(service)
      ipcRenderer.on('accounts:changed', listener)
      return () => ipcRenderer.removeListener('accounts:changed', listener)
    }
  },
  // The Changes panel: what changed since the last save to GitHub (src/main/changes.ts)
  changes: {
    list: (folder: string) => ipcRenderer.invoke('changes:list', folder),
    file: (folder: string, path: string) => ipcRenderer.invoke('changes:file', folder, path),
    save: (folder: string, path: string, text: string) =>
      ipcRenderer.invoke('changes:save', folder, path, text),
    undo: (folder: string, path: string) => ipcRenderer.invoke('changes:undo', folder, path),
    openInEditor: (folder: string, path: string) =>
      ipcRenderer.invoke('changes:open-in-editor', folder, path),
    askClaude: (folder: string, path: string, question?: string) =>
      ipcRenderer.invoke('changes:ask-claude', folder, path, question)
  },
  updates: {
    get: () => ipcRenderer.invoke('update:get'),
    check: () => ipcRenderer.invoke('update:check'),
    install: () => ipcRenderer.send('update:install'),
    onState: (callback: (state: UpdateInfo) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, s: UpdateInfo): void => callback(s)
      ipcRenderer.on('update:state', listener)
      return () => ipcRenderer.removeListener('update:state', listener)
    }
  },
  app: {
    setTheme: (theme: 'dark' | 'light') => ipcRenderer.send('app:theme', theme),
    // The daily anonymous count of people using oneroof (Settings → General)
    getCountMe: (): Promise<boolean> => ipcRenderer.invoke('hello:get'),
    setCountMe: (on: boolean): Promise<boolean> => ipcRenderer.invoke('hello:set', on),
    feedback: () => ipcRenderer.send('app:feedback'),
    sendFeedback: (req: {
      kind: 'problem' | 'idea' | 'love' | 'other'
      title: string
      text: string
      withDetails: boolean
    }) => ipcRenderer.invoke('feedback:send', req),
    feedbackDetails: () => ipcRenderer.invoke('feedback:details'),
    openIssue: (url: string) => ipcRenderer.send('feedback:open-issue', url),
    resetInfo: () => ipcRenderer.invoke('app:reset-info'),
    reset: () => ipcRenderer.invoke('app:reset'),
    restore: () => ipcRenderer.invoke('app:restore')
  },
  // Live preview of a project, in a window docked at the top of the screen
  preview: {
    open: (folderPath: string) => ipcRenderer.invoke('preview:open', folderPath),
    get: () => ipcRenderer.invoke('preview:get'),
    action: (a: { type: string }) => ipcRenderer.send('preview:action', a),
    point: () => ipcRenderer.invoke('preview:point'),
    // The preview doctor's Fix button (value: a key's value, when it asks for one)
    fix: (value?: string) => ipcRenderer.invoke('preview:fix', value),
    // Who makes the change: 'oneroof' (its own AI) or 'claude' (the Claude panel). No argument: just read it
    pointWith: (next?: 'oneroof' | 'claude') => ipcRenderer.invoke('preview:point-with', next),
    cancelPoint: () => ipcRenderer.send('preview:point-cancel'),
    undoPoint: () => ipcRenderer.invoke('preview:point-undo'),
    holdAudio: (audio: Uint8Array, mime: string) =>
      ipcRenderer.invoke('preview:hold-audio', audio, mime),
    // Ctrl+Alt pressed (true) or let go (false) over the preview
    onHold: (callback: (on: boolean) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, on: boolean): void => callback(on)
      ipcRenderer.on('preview:hold', listener)
      return () => ipcRenderer.removeListener('preview:hold', listener)
    },
    // A change made after holding Ctrl+Alt (null if cancelled)
    onPointResult: (callback: (r: unknown) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, r: unknown): void => callback(r)
      ipcRenderer.on('preview:point-result', listener)
      return () => ipcRenderer.removeListener('preview:point-result', listener)
    },
    // Where the page goes inside the quick tab (null hides it)
    setRect: (r: { x: number; y: number; width: number; height: number } | null) =>
      ipcRenderer.send('preview:rect', r),
    setZoom: (factor: number) => ipcRenderer.send('preview:zoom', factor),
    setPhone: (on: boolean) => ipcRenderer.send('preview:phone', on),
    // The address bar: where the page is, and going to another page of the project
    page: () => ipcRenderer.invoke('preview:page'),
    // The Site view's <webview> (its page is the one in use while it shows; null when it goes)
    inApp: (webContentsId: number | null) => ipcRenderer.send('preview:in-app', webContentsId),
    // Something asked to show a project's site while the main window is in use
    onShowHere: (callback: () => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('preview:show-here', listener)
      return () => ipcRenderer.removeListener('preview:show-here', listener)
    },
    go: (text: string) => ipcRenderer.invoke('preview:go', text),
    onPage: (callback: (url: string) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, url: string): void => callback(url)
      ipcRenderer.on('preview:page', listener)
      return () => ipcRenderer.removeListener('preview:page', listener)
    },
    onState: (callback: (state: unknown) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, state: unknown): void => callback(state)
      ipcRenderer.on('preview:state', listener)
      return () => ipcRenderer.removeListener('preview:state', listener)
    }
  },
  mcp: {
    get: () => ipcRenderer.invoke('mcp:get'),
    setEnabled: (on: boolean) => ipcRenderer.invoke('mcp:set-enabled', on),
    regenerate: () => ipcRenderer.invoke('mcp:regenerate'),
    claudeCodeStatus: () => ipcRenderer.invoke('mcp:claude-code-status'),
    addToClaudeCode: () => ipcRenderer.invoke('mcp:add-to-claude-code'),
    editorStatus: (editor: 'claudeDesktop' | 'cursor') =>
      ipcRenderer.invoke('mcp:editor-status', editor),
    addToEditor: (editor: 'claudeDesktop' | 'cursor') =>
      ipcRenderer.invoke('mcp:add-to-editor', editor)
  },
  quick: {
    open: () => ipcRenderer.send('quick:open'),
    hide: () => ipcRenderer.send('quick:hide'),
    openMain: () => ipcRenderer.send('quick:open-main'),
    quit: () => ipcRenderer.send('quick:quit'),
    resize: (height: number, width?: number) => ipcRenderer.send('quick:resize', height, width),
    keepOpen: (on: boolean) => ipcRenderer.send('quick:keep-open', on),
    onKeepOpen: (callback: (on: boolean) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, on: boolean): void => callback(on)
      ipcRenderer.on('quick:keep-open', listener)
      return () => ipcRenderer.removeListener('quick:keep-open', listener)
    },
    // Another part of oneroof asked to show a project's preview here
    onPreview: (callback: (req: { folder: string }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, req: { folder: string }): void =>
        callback(req)
      ipcRenderer.on('quick:preview', listener)
      return () => ipcRenderer.removeListener('quick:preview', listener)
    },
    publish: (state: unknown) => ipcRenderer.send('quick:publish', state),
    getState: () => ipcRenderer.invoke('quick:get-state'),
    put: (req: { codeId: string; message?: string; canvasId?: string }) =>
      ipcRenderer.send('quick:put', req),
    toMain: (msg: Record<string, unknown>) => ipcRenderer.send('quick:to-main', msg),
    onCommand: (callback: (cmd: Record<string, unknown>) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, c: Record<string, unknown>): void =>
        callback(c)
      ipcRenderer.on('quick:command', listener)
      return () => ipcRenderer.removeListener('quick:command', listener)
    },
    getSettings: () => ipcRenderer.invoke('quick:get-settings'),
    setSettings: (next: { shortcut?: string; pill?: boolean; sound?: boolean }) =>
      ipcRenderer.invoke('quick:set-settings', next),
    onState: (callback: (state: unknown) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, state: unknown): void => callback(state)
      ipcRenderer.on('quick:state', listener)
      return () => ipcRenderer.removeListener('quick:state', listener)
    },
    onShown: (callback: (info: { via: 'shortcut' | 'hover' | 'tray' | 'click' }) => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        info: { via: 'shortcut' | 'hover' | 'tray' | 'click' }
      ): void => callback(info ?? { via: 'shortcut' })
      ipcRenderer.on('quick:shown', listener)
      return () => ipcRenderer.removeListener('quick:shown', listener)
    },
    onHidden: (callback: () => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('quick:hidden', listener)
      return () => ipcRenderer.removeListener('quick:hidden', listener)
    },
    // The pill: oneroof says when to play the hover sound (once per visit)
    onBlub: (callback: () => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('pill:blub', listener)
      return () => ipcRenderer.removeListener('pill:blub', listener)
    },
    onPut: (callback: (req: { codeId: string; message?: string; canvasId?: string }) => void) => {
      const listener = (
        _e: Electron.IpcRendererEvent,
        req: { codeId: string; message?: string }
      ): void => callback(req)
      ipcRenderer.on('quick:put', listener)
      return () => ipcRenderer.removeListener('quick:put', listener)
    }
  },
  project: {
    scan: (folderPath: string) => ipcRenderer.invoke('project:scan', folderPath),
    findExisting: (repoFullName: string) =>
      ipcRenderer.invoke('project:find-existing', repoFullName)
  },
  render: {
    getUser: () => ipcRenderer.invoke('render:get-user'),
    setKey: (key: string) => ipcRenderer.invoke('render:set-key', key),
    signOut: () => ipcRenderer.invoke('render:sign-out'),
    openKeys: () => ipcRenderer.invoke('render:open-keys'),
    stopWatching: () => ipcRenderer.invoke('render:stop-watching'),
    listServices: () => ipcRenderer.invoke('render:list-services'),
    getService: (serviceId: string) => ipcRenderer.invoke('render:get-service', serviceId),
    findService: (name: string) => ipcRenderer.invoke('render:find-service', name),
    latestDeploy: (serviceId: string) => ipcRenderer.invoke('render:latest-deploy', serviceId),
    deploy: (serviceId: string) => ipcRenderer.invoke('render:deploy', serviceId),
    rollback: (serviceId: string) => ipcRenderer.invoke('render:rollback', serviceId),
    detect: (folderPath: string) => ipcRenderer.invoke('render:detect', folderPath),
    writeBlueprint: (input: unknown) => ipcRenderer.invoke('render:write-blueprint', input),
    openBlueprint: (repoUrl: string) => ipcRenderer.invoke('render:open-blueprint', repoUrl)
  },
  vercel: {
    getUser: () => ipcRenderer.invoke('vercel:get-user'),
    startSignIn: () => ipcRenderer.invoke('vercel:start-sign-in'),
    finishSignIn: () => ipcRenderer.invoke('vercel:finish-sign-in'),
    cancelSignIn: () => ipcRenderer.invoke('vercel:cancel-sign-in'),
    signOut: () => ipcRenderer.invoke('vercel:sign-out'),
    deploy: (request: unknown) => ipcRenderer.invoke('vercel:deploy', request),
    // The deploy doctor: why the last deploy of a block failed, and its fix
    diagnosis: (nodeId: string) => ipcRenderer.invoke('doctor:get', nodeId),
    fix: (nodeId: string, value?: string) => ipcRenderer.invoke('doctor:fix', nodeId, value),
    openGithubAccess: () => ipcRenderer.invoke('vercel:open-github-access'),
    rollback: (projectId: string) => ipcRenderer.invoke('vercel:rollback', projectId),
    findForRepo: (repoFullName: string) => ipcRenderer.invoke('vercel:find-for-repo', repoFullName),
    isBehind: (projectId: string) => ipcRenderer.invoke('vercel:is-behind', projectId),
    latestDeployment: (projectId: string) =>
      ipcRenderer.invoke('vercel:latest-deployment', projectId),
    onDeployProgress: (
      callback: (update: { nodeId: string; message: string; logs?: string[] }) => void
    ) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        update: { nodeId: string; message: string; logs?: string[] }
      ): void => callback(update)
      ipcRenderer.on('vercel:deploy-progress', listener)
      return () => ipcRenderer.removeListener('vercel:deploy-progress', listener)
    }
  },
  github: {
    getUser: () => ipcRenderer.invoke('github:get-user'),
    startSignIn: () => ipcRenderer.invoke('github:start-sign-in'),
    finishSignIn: () => ipcRenderer.invoke('github:finish-sign-in'),
    cancelSignIn: () => ipcRenderer.invoke('github:cancel-sign-in'),
    signOut: () => ipcRenderer.invoke('github:sign-out'),
    signedOutReason: () => ipcRenderer.invoke('github:signed-out-reason'),
    push: (request: unknown) => ipcRenderer.invoke('github:push', request),
    getCredit: () => ipcRenderer.invoke('github:get-credit'),
    setCredit: (on: boolean) => ipcRenderer.invoke('github:set-credit', on),
    suggestMessage: (folderPath: string) =>
      ipcRenderer.invoke('github:suggest-message', folderPath),
    // Subscribe to live progress messages; returns a function that unsubscribes
    onPushProgress: (callback: (update: { nodeId: string; message: string }) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        update: { nodeId: string; message: string }
      ): void => callback(update)
      ipcRenderer.on('github:push-progress', listener)
      return () => ipcRenderer.removeListener('github:push-progress', listener)
    }
  }
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('oneroof', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.oneroof = api
}
