import { ipcMain } from 'electron'
import { spawn } from 'child_process'
import { readFileSync, writeFileSync } from 'fs'
import { resolve, sep } from 'path'
import { diagnoses, type Diagnosis } from './deploy-rules'
import { putVercelEnv, vercelApi } from './vercel'
import { setSecret, syncSecrets } from './secrets'
import { isPickedFolder } from './folders'
import { envFor, findNode } from './runtime'

// The deploy doctor's fixes. The rules (deploy-rules.ts) say what went wrong;
// this does what the Fix it button promises, then says what comes next:
// deploy again, or save to GitHub first (pushing deploys by itself).

export type FixResult = { next: 'deploy' | 'push'; done: string; commitMessage?: string }

function inside(folder: string, file: string): string {
  const base = resolve(folder)
  const full = resolve(base, file)
  if (!full.startsWith(base + sep)) throw new Error('That file is outside the project')
  return full
}

function npmInstall(folder: string, name: string, dev: boolean): Promise<void> {
  const node = findNode()
  if (!node)
    return Promise.reject(
      new Error('Node.js is needed to add packages. Open the preview once to set it up.')
    )
  return new Promise((done, fail) => {
    const out: string[] = []
    const child = spawn(
      node.node,
      [node.npmCli, 'install', dev ? '--save-dev' : '--save', name, '--no-fund', '--no-audit'],
      { cwd: folder, env: envFor(node), windowsHide: true }
    )
    const timer = setTimeout(() => child.kill(), 4 * 60 * 1000)
    child.stdout?.on('data', (d) => out.push(String(d)))
    child.stderr?.on('data', (d) => out.push(String(d)))
    child.on('error', (e) => fail(e))
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) done()
      else {
        const last = out.join('').trim().split('\n').slice(-3).join(' ')
        fail(new Error(`npm couldn't add ${name}. ${last}`.trim()))
      }
    })
  })
}

async function apply(
  r: { diagnosis: Diagnosis; projectId: string; folder?: string },
  value?: string
): Promise<FixResult> {
  const fix = r.diagnosis.fix
  if (!fix) throw new Error('oneroof has no automatic fix for this one')
  const needFolder = (): string => {
    if (!r.folder || !isPickedFolder(r.folder))
      throw new Error('Choose the project folder in the Code block first')
    return r.folder
  }
  const id = encodeURIComponent(r.projectId)
  switch (fix.kind) {
    case 'vercel-env':
      await putVercelEnv(r.projectId, {
        key: fix.name,
        value: fix.value,
        type: 'encrypted',
        visibility: 'config',
        target: ['production', 'preview', 'development']
      })
      return { next: 'deploy', done: `Set ${fix.name} on Vercel.` }
    case 'vercel-settings':
      await vercelApi(`/v9/projects/${id}`, { method: 'PATCH', body: fix.patch })
      return { next: 'deploy', done: 'Changed the Vercel settings.' }
    case 'send-key': {
      const n = await syncSecrets(needFolder(), r.projectId, [fix.name])
      if (!n) throw new Error(`${fix.name} isn't in the .env file anymore`)
      return { next: 'deploy', done: `Sent ${fix.name} to Vercel.` }
    }
    case 'ask-key': {
      const v = (value ?? '').trim()
      if (!v) throw new Error(`Paste the value of ${fix.name} first`)
      const folder = needFolder()
      setSecret(folder, fix.name, v) // kept in .env, which never goes to GitHub
      await syncSecrets(folder, r.projectId, [fix.name])
      return { next: 'deploy', done: `Saved ${fix.name} in .env and sent it to Vercel.` }
    }
    case 'fix-import': {
      const file = inside(needFolder(), fix.file)
      const text = readFileSync(file, 'utf8')
      const esc = fix.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      // Only the import's own text, inside its quotes
      const re = new RegExp(`(['"\`])${esc}\\1`, 'g')
      if (!re.test(text)) throw new Error(`Couldn't find "${fix.from}" in ${fix.file} anymore`)
      writeFileSync(
        file,
        text.replace(re, (_m, q: string) => `${q}${fix.to}${q}`)
      )
      return {
        next: 'push',
        done: `Changed "${fix.from}" to "${fix.to}" in ${fix.file}.`,
        commitMessage: `Fix the capital letters in an import in ${fix.file}`
      }
    }
    case 'install-package':
      await npmInstall(needFolder(), fix.name, fix.dev)
      return {
        next: 'push',
        done: `Added ${fix.name} to package.json.`,
        commitMessage: `Add ${fix.name}, which the site needs to build`
      }
  }
}

export function registerDoctorIpc(): void {
  ipcMain.handle('doctor:get', (_e, nodeId: unknown) => {
    const r = diagnoses.get(String(nodeId))
    return r ? r.diagnosis : null
  })
  ipcMain.handle('doctor:fix', async (_e, nodeId: unknown, value: unknown) => {
    const r = diagnoses.get(String(nodeId))
    if (!r) throw new Error('Nothing to fix right now. Deploy again to check.')
    const result = await apply(r, typeof value === 'string' ? value : undefined)
    diagnoses.delete(String(nodeId))
    return result
  })
}
