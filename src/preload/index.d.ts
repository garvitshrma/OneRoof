import { ElectronAPI } from '@electron-toolkit/preload'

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
}

type PushResult = {
  repoUrl: string
  fullName: string
  filesChanged: number
  branch: string
  commitSha: string
}

type SavedCanvas = {
  version: number
  nodes: unknown[]
  edges: unknown[]
  viewport?: { x: number; y: number; zoom: number }
}

declare global {
  interface Window {
    electron: ElectronAPI
    oneroof: {
      pickFolder: () => Promise<FolderInfo | null>
      folderInfo: (
        folderPath: string
      ) => Promise<{ exists: boolean; isGitRepo: boolean; allowed: boolean }>
      canvas: {
        load: () => Promise<SavedCanvas | null>
        save: (canvas: SavedCanvas) => Promise<void>
        saveNow: (canvas: SavedCanvas) => void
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
        }) => Promise<{ projectId: string; projectName: string; url: string }>
        openGithubAccess: () => Promise<void>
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
        push: (request: PushRequest) => Promise<PushResult>
        onPushProgress: (
          callback: (update: { nodeId: string; message: string }) => void
        ) => () => void
      }
    }
  }
}
