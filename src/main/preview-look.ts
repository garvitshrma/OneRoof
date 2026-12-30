import { BrowserWindow, nativeImage, type NativeImage } from 'electron'

// "Eyes" for AI editors: a picture of the running preview, taken in a hidden
// window of its own at a fixed size. It doesn't depend on the quick tab being
// open or on the panel's size and zoom, so the AI sees what a visitor sees.
// Only the preview's own address (on this computer) is ever loaded.

export type LookOptions = {
  url: string
  device?: 'desktop' | 'phone'
  find?: string // text on the page or a CSS selector: scroll to it and crop around it
  scroll?: 'top' | 'middle' | 'bottom'
  wholePage?: boolean
}

export type Look = {
  image: { data: string; mimeType: string }
  note: string // what the picture shows, in plain words
  errors: string[] // errors the page printed while loading
}

const SIZES = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } }
const PHONE_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const MAX_TALL = 3000 // whole-page pictures stop here
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

let win: BrowserWindow | null = null
let busy: Promise<unknown> = Promise.resolve()

function lookWindow(): BrowserWindow {
  if (win && !win.isDestroyed()) return win
  win = new BrowserWindow({
    show: false,
    width: SIZES.desktop.width,
    height: SIZES.desktop.height,
    useContentSize: true,
    webPreferences: {
      offscreen: true, // paints without being on screen, so capturePage always works
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'preview'
    }
  })
  const wc = win.webContents
  wc.setAudioMuted(true)
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (e, to) => {
    // Stay on the preview: links elsewhere are not followed
    const here = wc.getURL()
    if (here && new URL(to).origin === new URL(here).origin) return
    e.preventDefault()
  })
  win.on('closed', () => (win = null))
  return win
}

// Only the preview server on this computer
function isLocal(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname)
  } catch {
    return false
  }
}

// Runs in the page: scroll to what was asked for and say where it is
const PLACE_SCRIPT = (find: string | null, scroll: string | null): string => `(() => {
  const find = ${JSON.stringify(find)}, scroll = ${JSON.stringify(scroll)};
  const H = () => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
  let el = null;
  if (find) {
    try { el = document.querySelector(find); } catch (e) { /* not a selector: look for text */ }
    if (!el) {
      const want = find.trim().toLowerCase();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let best = null;
      while (walker.nextNode()) {
        const t = (walker.currentNode.textContent || '').trim().toLowerCase();
        if (!t || !t.includes(want)) continue;
        const p = walker.currentNode.parentElement;
        if (!p || p.closest('script,style,noscript')) continue;
        const r = p.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (!best || t.length < best.len) best = { el: p, len: t.length };
      }
      el = best ? best.el : null;
    }
    if (!el) return { found: false, height: H() };
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = el.getBoundingClientRect();
    return { found: true, height: H(), box: { x: r.left, y: r.top, w: r.width, h: r.height },
      what: el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') };
  }
  const h = H(), vh = window.innerHeight;
  const y = scroll === 'bottom' ? h - vh : scroll === 'middle' ? (h - vh) / 2 : 0;
  window.scrollTo(0, Math.max(0, y));
  return { found: null, height: h, y: window.scrollY };
})()`

type Placed = {
  found: boolean | null
  height: number
  y?: number
  box?: { x: number; y: number; w: number; h: number }
  what?: string
}

function encode(img: NativeImage, maxWidth: number): { data: string; mimeType: string } {
  let out = img
  const { width } = img.getSize()
  if (width > maxWidth) out = img.resize({ width: maxWidth, quality: 'good' })
  // JPEG keeps pictures small, which saves the user's AI plan
  return { data: out.toJPEG(72).toString('base64'), mimeType: 'image/jpeg' }
}

async function capture(o: LookOptions): Promise<Look> {
  if (!isLocal(o.url))
    throw new Error('oneroof only looks at the preview running on this computer.')
  const device = o.device === 'phone' ? 'phone' : 'desktop'
  const size = SIZES[device]
  const w = lookWindow()
  const wc = w.webContents
  w.setContentSize(size.width, size.height)
  wc.setUserAgent(device === 'phone' ? PHONE_AGENT : wc.session.getUserAgent())

  const errors: string[] = []
  const onConsole = (d: { level: string; message: string }): void => {
    if (d.level === 'error' && errors.length < 8) errors.push(d.message.slice(0, 300))
  }
  wc.on('console-message', onConsole)
  try {
    try {
      await Promise.race([
        wc.loadURL(o.url),
        sleep(15_000).then(() => {
          throw new Error('timeout')
        })
      ])
    } catch (err) {
      const msg = err instanceof Error ? err.message : ''
      if (msg === 'timeout')
        throw new Error('The preview took too long to load. Check get_preview for errors.', {
          cause: err
        })
      if (!/ERR_ABORTED/.test(msg))
        throw new Error(`The preview didn't load (${msg}).`, { cause: err })
    }
    await sleep(900) // let fonts, pictures and first animations settle

    const placed = (await wc
      .executeJavaScript(PLACE_SCRIPT(o.find?.trim() || null, o.scroll ?? null))
      .catch(() => null)) as Placed | null
    await sleep(350) // smooth scrolling and lazy pictures

    if (o.wholePage && !o.find) {
      const tall = Math.min(Math.max(placed?.height ?? size.height, size.height), MAX_TALL)
      await wc.executeJavaScript('window.scrollTo(0, 0)').catch(() => {})
      w.setContentSize(size.width, tall)
      await sleep(700)
      const img = await wc.capturePage()
      const cut = (placed?.height ?? 0) > MAX_TALL
      return {
        image: encode(img, device === 'phone' ? size.width : 900),
        note: `The whole page at ${device} width (${size.width}px)${cut ? `, the first ${MAX_TALL}px of ${placed!.height}px` : ''}.`,
        errors
      }
    }

    if (o.find && placed?.found && placed.box) {
      const pad = 40
      const b = placed.box
      const x = Math.max(0, Math.floor(b.x - pad))
      const y = Math.max(0, Math.floor(b.y - pad))
      const rect = {
        x,
        y,
        width: Math.min(size.width - x, Math.ceil(b.w + pad * 2)),
        height: Math.min(size.height - y, Math.ceil(b.h + pad * 2))
      }
      // Very small things look better with some of the page around them
      const tiny = rect.width < 240 || rect.height < 120
      const img = tiny ? await wc.capturePage() : await wc.capturePage(rect)
      return {
        image: encode(img, 1280),
        note: tiny
          ? `The screen around "${o.find}" (${placed.what}), at ${device} width. It's in the middle of the picture.`
          : `"${o.find}" (${placed.what}) and the space around it, at ${device} width.`,
        errors
      }
    }

    const img = await wc.capturePage()
    const where =
      o.find && placed?.found === false
        ? `Couldn't find "${o.find}" on the page, so this is the top of the page`
        : o.scroll === 'bottom'
          ? 'The bottom of the page'
          : o.scroll === 'middle'
            ? 'The middle of the page'
            : 'The top of the page, as a visitor first sees it'
    return {
      image: encode(img, 1280),
      note: `${where}, at ${device} width (${size.width}×${size.height}). The page is ${placed?.height ?? '?'}px tall.`,
      errors
    }
  } finally {
    wc.off('console-message', onConsole)
  }
}

// One picture at a time: the window is shared
export function lookAtPreview(o: LookOptions): Promise<Look> {
  const next = busy.then(() => capture(o))
  busy = next.catch(() => {})
  return next
}

// The picture the person circled, made smaller for sending
export function selectionImage(path: string): { data: string; mimeType: string } | null {
  try {
    const img = nativeImage.createFromPath(path)
    if (img.isEmpty()) return null
    return encode(img, 1000)
  } catch {
    return null
  }
}
