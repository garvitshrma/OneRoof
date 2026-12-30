import { app, clipboard, type WebContents } from 'electron'
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { POINT_SCRIPT, POINT_WORLD } from './point-page'

// "Point and change": the person circles part of their site in the preview and
// says what should change. oneroof finds what's inside the circle, crops a
// picture of it, and turns it into a precise request for an AI editor.

export type Candidate = {
  tag: string
  id?: string
  classes?: string[]
  text?: string
  href?: string
  src?: string
  source?: string // "src/components/Hero.jsx:42" when the project provides it
  box: { x: number; y: number; w: number; h: number }
  style: Record<string, string>
  html: string
  hits: number
}

export type PointSelection = {
  request: string
  url: string
  folder: string | null
  imagePath: string | null
  candidates: Candidate[]
  loaded: string[] // files the page really uses (paths or URL paths)
  at: number
}

type PageResult = {
  request: string
  url: string
  viewport: { w: number; h: number }
  crop: { x: number; y: number; w: number; h: number }
  candidates: Candidate[]
  loaded?: string[]
}

let latest: PointSelection | null = null
let active: WebContents | null = null

export function latestSelection(): PointSelection | null {
  return latest
}

const pointDir = (): string => join(app.getPath('userData'), 'point')

// Keep the last 10 pictures, so older requests still find theirs
function keepRecent(dir: string): void {
  try {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.png'))
      .map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
    for (const { f } of files.slice(10)) rmSync(join(dir, f), { force: true })
  } catch {
    /* only tidying */
  }
}

function describe(c: Candidate, i: number): string {
  const name = `<${c.tag}${c.id ? `#${c.id}` : ''}${c.classes ? `.${c.classes.join('.')}` : ''}>`
  const bits = [
    c.text ? `"${c.text}"` : null,
    c.source ? `in ${c.source}` : null,
    `${c.style.fontSize} ${c.style.fontWeight}, colour ${c.style.color}, background ${c.style.background}`
  ].filter(Boolean)
  return `${i + 1}. ${name} ${bits.join(' · ')}\n   ${c.html}`
}

// The request as text an AI editor can act on
export function selectionPrompt(s: PointSelection): string {
  return [
    `Change on my site, picked in oneroof's live preview (${s.url}):`,
    `"${s.request}"`,
    '',
    s.imagePath ? `Picture of the area I circled: ${s.imagePath}` : null,
    s.folder ? `Project folder: ${s.folder}` : null,
    '',
    'Elements inside my circle, most likely first:',
    ...s.candidates.map(describe),
    '',
    "Work out which of these elements my request is about, find them in the code (use the file and line when it's given, otherwise search for the text), and make the change. Leave everything else as it is."
  ]
    .filter((l) => l !== null)
    .join('\n')
}

// Runs the drawing layer in the page and waits for the person to finish.
// Returns null if they cancelled (Esc).
export async function pointAndAsk(
  wc: WebContents,
  zoom: number,
  folder: string | null,
  hold = false
): Promise<PointSelection | null> {
  if (active && !active.isDestroyed()) await cancelPoint()
  active = wc
  try {
    if (hold) {
      await wc.executeJavaScriptInIsolatedWorld(POINT_WORLD, [
        { code: 'window.__oneroofHoldMode = true' }
      ])
    }
    const result = (await wc.executeJavaScriptInIsolatedWorld(
      POINT_WORLD,
      [{ code: POINT_SCRIPT }],
      true
    )) as PageResult | null
    if (!result) return null

    // The picture: page pixels times the preview's zoom are the view's pixels
    let imagePath: string | null = null
    try {
      const rect = {
        x: Math.round(result.crop.x * zoom),
        y: Math.round(result.crop.y * zoom),
        width: Math.max(1, Math.round(result.crop.w * zoom)),
        height: Math.max(1, Math.round(result.crop.h * zoom))
      }
      const image = await wc.capturePage(rect)
      const dir = pointDir()
      mkdirSync(dir, { recursive: true })
      imagePath = join(dir, `change-${Date.now()}.png`)
      writeFileSync(imagePath, image.toPNG())
      keepRecent(dir)
    } catch {
      imagePath = null // the request still works without the picture
    }

    latest = {
      request: result.request.slice(0, 500),
      url: result.url,
      folder,
      imagePath,
      candidates: result.candidates.slice(0, 12),
      loaded: Array.isArray(result.loaded) ? result.loaded.slice(0, 600) : [],
      at: Date.now()
    }
    return latest
  } finally {
    if (active === wc) active = null
  }
}

// A note in the preview page: still working (sticky) or done (fades out)
export async function pageNote(wc: WebContents, message: string, done: boolean): Promise<void> {
  await wc
    .executeJavaScriptInIsolatedWorld(POINT_WORLD, [
      {
        code: `window.__oneroofPoint && window.__oneroofPoint.${done ? 'finish' : 'say'}(${JSON.stringify(message)})`
      }
    ])
    .catch(() => null)
}

// Calls the drawing layer in the page and returns what it says
export async function pageCall(wc: WebContents, call: string): Promise<unknown> {
  return wc
    .executeJavaScriptInIsolatedWorld(POINT_WORLD, [
      { code: `window.__oneroofPoint ? window.__oneroofPoint.${call} : 'gone'` }
    ])
    .catch(() => 'gone')
}

export function copySelection(s: PointSelection): void {
  clipboard.writeText(selectionPrompt(s))
}

export async function cancelPoint(): Promise<void> {
  const wc = active
  if (!wc || wc.isDestroyed()) return
  await wc
    .executeJavaScriptInIsolatedWorld(POINT_WORLD, [
      { code: 'window.__oneroofPoint && window.__oneroofPoint.cancel()' }
    ])
    .catch(() => null)
}
