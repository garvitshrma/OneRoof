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
}

declare global {
  interface Window {
    electron: ElectronAPI
    oneroof: {
      pickFolder: () => Promise<FolderInfo | null>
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
