<p align="center">
  <img src="build/icon.png" width="96" height="96" alt="oneroof logo" />
</p>

<h1 align="center">oneroof</h1>

<p align="center">
  <strong>Everything after the code, under one roof.</strong><br />
  A desktop app that puts your projects online: code on GitHub, websites on Vercel, backends on Render,<br />
  all with your own accounts. No terminals, no dashboards.
</p>

<p align="center">
  <a href="https://github.com/garvitshrma/oneroof-releases/releases/latest/download/OneRoof-Setup.exe"><strong>Download for Windows</strong></a>
  ·
  <a href="https://oneroofs.vercel.app">Website</a>
  ·
  <a href="https://oneroofs.vercel.app/docs/">Docs</a>
  ·
  <a href="https://oneroofs.vercel.app/changelog/">Changelog</a>
</p>

---

## What it does

AI tools like Claude, Cursor and Lovable make writing an app quick. Putting it online still means a repo, keys, deploy settings and logs nobody explains. oneroof turns all of that into blocks on a canvas:

- **A canvas per project.** Your folder, GitHub, Vercel, Render and your keys are blocks; a line between two blocks says where things go. oneroof looks inside your folder and lays the blocks out for you.
- **Put it online in one click.** One checklist saves your code to GitHub, deploys the website and backend, sends your keys, and connects the website to the backend, skipping whatever is already done.
- **Live preview.** Press ▶ on a project and oneroof runs it on your computer and shows it in the quick tab, in a computer view or a phone view, updating as files change. If the project needs Node.js, oneroof installs its own copy.
- **The quick tab.** A pill at the top of the screen (or `Ctrl+Shift+O`) to preview, save and update any project, see live status and errors, roll back, or add a key, without opening the main window.
- **Use it from your AI.** Claude, Cursor and Claude Code can use oneroof through its MCP server: list projects, check them, open the preview, put them online, roll back. Anything that changes something online asks you first.
- **An AI that plans on the canvas.** Say what you want; the plan shows up as see-through blocks before anything runs.

oneroof runs on Windows 10 and 11. It's free during early access.

## Development

You'll need [Node.js](https://nodejs.org) 20 or newer, other frameworks coming soon.

```bash
npm install
npm run dev        # oneroof with hot reload
```

The development copy keeps its settings in its own folder (`%APPDATA%\oneroof-dev`), so it can run next to an installed oneroof without touching its data. The first start copies your projects and sign-ins over from the installed app.

```bash
npm run typecheck  # TypeScript, for the main process and the app
npm run lint       # ESLint
npm run build:win  # the Windows installer, in dist/OneRoof-Setup.exe
```

To test the "no Node.js on this computer" path without uninstalling Node, start oneroof with `ONEROOF_IGNORE_SYSTEM_NODE=1` (in PowerShell: `$env:ONEROOF_IGNORE_SYSTEM_NODE = "1"; npm run dev`).

## How it's built

[Electron](https://www.electronjs.org) with [electron-vite](https://electron-vite.org), React and TypeScript. The canvas uses [React Flow](https://reactflow.dev), state lives in [zustand](https://zustand.docs.pmnd.rs), and git runs in-process with [isomorphic-git](https://isomorphic-git.org), so users never need git installed.

```
src/
  main/        the main process: everything that touches the network, files and keys
    github.ts, git-push.ts       GitHub sign-in (device flow) and pushing code
    vercel.ts, render.ts         deploying websites and backends, rollback
    secrets.ts                   reading .env files and sending keys where they're needed
    canvas-store.ts              one saved canvas per project
    quick.ts                     the tray, the global shortcut, the hover pill and the quick tab
    preview.ts, runtime.ts       live preview: running projects, installing Node.js
    mcp.ts                       the MCP server for AI editors (+ resources/mcp-bridge.cjs)
    claude-code.ts, editor-config.ts   one-click setup for Claude Code, Claude and Cursor
  preload/     the small, typed bridge between the app and the main process
  renderer/    the app itself (React)
    nodes/       the blocks on the canvas
    commands/    every action, shared by the buttons, the quick tab and the AI
    setup/       first-run setup, the smart canvas and the Put it online checklist
    quick/       the quick tab, the preview pane and the hover pill
    ai/          the AI planner
```

## Privacy and safety

- **Your accounts, your keys.** Sign-ins and keys are stored encrypted on your computer (Electron `safeStorage`) and stay in the main process: never in the app's pages, the canvas files or the AI.
- **Your accounts are used directly.** oneroof talks straight to GitHub, Vercel and Render on your behalf. The only oneroof server writes commit notes, and it sees your GitHub sign-in once, to check who you are.
- **Sign-ins happen on each service's own page,** in your own browser.
- **The MCP server is off until you turn it on.** It listens only on your computer, needs a secret key, refuses requests from web pages, and asks before anything changes online.
- **Commit notes.** When you save without a note and have an AI set up, your AI provider sees the names of changed files and the changed lines, with anything that looks like a key replaced by `[hidden]`. `.env` and key files are never read. Without an AI key of your own, that summary goes to the oneroof server (the `server/` folder), which writes the note and keeps nothing but a count of notes per day. If that isn't available, oneroof writes the note itself from the file names.
- **Credit, only where it's due.** When oneroof writes a commit note, it adds itself as co-author, so GitHub shows the oneroof logo beside you. Notes you type are yours alone, and you can turn this off in Settings.
- **Previews stay local.** Projects listen only on `127.0.0.1`, and the preview page runs locked away from oneroof and your files.

## Credits

Built by [Garvit Sharma](https://github.com/garvitshrma). The watercolour cottage in the installer is by the artist Jennifer.
