import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

// Custom APIs for renderer
const api = {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  folderInfo: (folderPath: string) => ipcRenderer.invoke('folder:info', folderPath),
  canvas: {
    load: () => ipcRenderer.invoke('canvas:load'),
    save: (canvas: unknown) => ipcRenderer.invoke('canvas:save', canvas),
    saveNow: (canvas: unknown) => ipcRenderer.send('canvas:save-now', canvas)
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
  project: {
    scan: (folderPath: string) => ipcRenderer.invoke('project:scan', folderPath)
  },
  render: {
    getUser: () => ipcRenderer.invoke('render:get-user'),
    setKey: (key: string) => ipcRenderer.invoke('render:set-key', key),
    signOut: () => ipcRenderer.invoke('render:sign-out'),
    openKeys: () => ipcRenderer.invoke('render:open-keys'),
    listServices: () => ipcRenderer.invoke('render:list-services'),
    getService: (serviceId: string) => ipcRenderer.invoke('render:get-service', serviceId),
    findService: (name: string) => ipcRenderer.invoke('render:find-service', name),
    latestDeploy: (serviceId: string) => ipcRenderer.invoke('render:latest-deploy', serviceId),
    deploy: (serviceId: string) => ipcRenderer.invoke('render:deploy', serviceId),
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
    openGithubAccess: () => ipcRenderer.invoke('vercel:open-github-access'),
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
    push: (request: unknown) => ipcRenderer.invoke('github:push', request),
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
