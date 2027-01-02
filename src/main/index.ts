import { app, shell, BrowserWindow, ipcMain, dialog } from 'electron'
import { join, basename, dirname } from 'path'
import { spawn } from 'child_process'
import { existsSync, cpSync, readdirSync } from 'fs'
import { registerGithubIpc } from './github'
import { registerPushIpc } from './git-push'
import { registerFolderIpc, rememberPickedFolder } from './folders'
import { hasProjects, registerCanvasIpc } from './canvas-store'
import { registerVercelIpc } from './vercel'
import { registerSecretsIpc } from './secrets'
import { registerAiIpc } from './ai'
import { registerRenderIpc } from './render'
import { registerWiringIpc } from './wiring'
import { registerScanIpc } from './scan'
import { openQuickPanel, registerQuickIpc, setupQuick, showMainWindow } from './quick'
import { registerMcpIpc, setupMcp } from './mcp'
import { registerResetIpc, runPendingReset } from './reset'
import { registerPreviewIpc, guardWebviews } from './preview'
import { registerUpdaterIpc, setupUpdater } from './updater'
import { setupHello } from './hello'
import { registerFeedbackIpc } from './feedback'
import { registerDoctorIpc } from './deploy-doctor'
import { registerClaudePanelIpc } from './claude-panel'
import { registerTerminalIpc } from './terminal'
import { registerChangesIpc } from './changes'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
// The oneroof logo for the window and taskbar (on every system, not just Linux)
import icon from '../../resources/window.png?asset'

function createWindow(): BrowserWindow {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 620,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0b0b0c',
    // No native title bar: oneroof draws its own top bar. On Windows and Linux the
    // minimise / maximise / close buttons are kept and drawn over the top right.
    titleBarStyle: 'hidden',
    ...(process.platform !== 'darwin'
      ? { titleBarOverlay: { color: '#0b0b0c', symbolColor: '#cfcfd4', height: 48 } }
      : { trafficLightPosition: { x: 16, y: 17 } }),
    ...(process.platform !== 'darwin' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      webviewTag: true // the Site view shows the project's page in one (locked down in guardWebviews)
    }
  })
  guardWebviews(mainWindow)

  // First run: the main window, for setup. After that oneroof starts quietly,
  // as the pill at the top of the screen with the quick tab open, and the main
  // window waits until you ask for it ("Open oneroof")
  mainWindow.on('ready-to-show', () => {
    if (hasProjects()) openQuickPanel()
    else mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return mainWindow
}

// The Windows installer (Squirrel) starts oneroof with a flag at install,
// update and uninstall time, to add or remove the Start menu and desktop
// shortcuts. Do that and quit, without opening any window.
function handleInstallerEvent(): boolean {
  if (process.platform !== 'win32') return false
  const flag = process.argv[1]
  if (!flag?.startsWith('--squirrel-')) return false
  const updateExe = join(dirname(process.execPath), '..', 'Update.exe')
  const exe = basename(process.execPath)
  const run = (args: string[]): void => {
    try {
      spawn(updateExe, args, { detached: true }).on('close', () => app.quit())
    } catch {
      app.quit()
    }
  }
  if (flag === '--squirrel-install' || flag === '--squirrel-updated') {
    run([`--createShortcut=${exe}`])
    return true
  }
  if (flag === '--squirrel-uninstall') {
    run([`--removeShortcut=${exe}`])
    return true
  }
  if (flag === '--squirrel-obsolete') {
    app.quit()
    return true
  }
  return false // --squirrel-firstrun: just open normally
}
const installerEvent = handleInstallerEvent()

// The development copy (npm run dev) keeps its own settings folder, so it can run
// next to the installed oneroof instead of being sent to it by the one-at-a-time
// lock. The first time, it starts from a copy of the installed app's projects,
// keys and sign-ins (Chromium's own cache folders are skipped).
if (!app.isPackaged) {
  const real = app.getPath('userData')
  const dev = real + '-dev'
  if (!existsSync(dev) && existsSync(real)) {
    const skip = new Set([
      'Cache',
      'Code Cache',
      'GPUCache',
      'DawnCache',
      'DawnGraphiteCache',
      'DawnWebGPUCache',
      'GrShaderCache',
      'ShaderCache',
      'Crashpad',
      'blob_storage',
      'Network',
      'Session Storage',
      'Shared Dictionary',
      'SharedStorage',
      'Local Storage',
      'IndexedDB',
      'Service Worker',
      'lockfile',
      'SingletonLock',
      'SingletonCookie',
      'SingletonSocket'
    ])
    try {
      for (const name of readdirSync(real)) {
        if (skip.has(name)) continue
        cpSync(join(real, name), join(dev, name), { recursive: true })
      }
    } catch (err) {
      console.warn('[dev] could not copy settings from the installed app:', err)
    }
  }
  app.setPath('userData', dev)
}

// One oneroof at a time: opening it again brings the running one forward
const gotLock = installerEvent ? false : app.requestSingleInstanceLock()
if (!gotLock) {
  if (!installerEvent) {
    // Say so in the terminal, instead of quietly handing over and exiting
    console.log(
      '\noneroof is already running (look for its tray icon). Bringing it to the front.\n' +
        'To start this copy instead, quit that one from its tray icon first.\n'
    )
    app.quit()
  }
} else app.on('second-instance', () => (hasProjects() ? openQuickPanel() : showMainWindow()))

// A "Start fresh" or "Bring back my setup" asked for at the last quit. Only the
// copy that holds the lock moves files, and before anything has opened them.
if (gotLock && !installerEvent) runPendingReset()

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(() => {
  if (!gotLock) return
  // Set app user model id for windows
  electronApp.setAppUserModelId('com.garvitshrma.oneroof')

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerGithubIpc()
  registerPushIpc()
  registerFolderIpc()
  registerCanvasIpc()
  registerVercelIpc()
  registerSecretsIpc()
  registerAiIpc()
  registerRenderIpc()
  registerWiringIpc()
  registerScanIpc()
  registerQuickIpc()
  registerMcpIpc()
  registerResetIpc()
  registerPreviewIpc()
  registerUpdaterIpc()
  registerFeedbackIpc()
  registerDoctorIpc()
  registerClaudePanelIpc()
  registerTerminalIpc()
  registerChangesIpc()
  setupUpdater()
  setupHello()

  // The window's own colours (title bar buttons, background) follow the theme
  ipcMain.on('app:theme', (e, theme: unknown) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return
    const light = theme === 'light'
    win.setBackgroundColor(light ? '#f4f4f6' : '#0b0b0c')
    if (process.platform !== 'darwin') {
      win.setTitleBarOverlay({
        color: light ? '#f4f4f6' : '#0b0b0c',
        symbolColor: light ? '#3a3a42' : '#cfcfd4',
        height: 48
      })
    }
  })

  // IPC test
  ipcMain.on('ping', () => console.log('pong'))

  // Opens the system folder picker and returns info about the chosen folder
  ipcMain.handle('pick-folder', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    if (result.canceled || result.filePaths.length === 0) return null

    const folderPath = result.filePaths[0]
    rememberPickedFolder(folderPath)
    return {
      folderPath,
      projectName: basename(folderPath),
      isGitRepo: existsSync(join(folderPath, '.git'))
    }
  })

  setupQuick(createWindow())
  setupMcp() // AI editors (off until switched on in Settings)

  app.on('activate', function () {
    // On macOS, clicking the dock icon brings the window back
    showMainWindow()
  })
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and require them here.
