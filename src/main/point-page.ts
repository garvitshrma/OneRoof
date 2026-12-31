// The part of "Point and change" that runs inside the preview page.
// It's injected into a separate script world (the page's own code can't see or
// break it), draws on a layer above the site, and returns what was circled.
// Everything lives in a shadow root, so the site's CSS can't restyle it.

export const POINT_WORLD = 1012

export const POINT_SCRIPT = String.raw`
(() => new Promise((resolve) => {
  if (window.__oneroofPoint) window.__oneroofPoint.cancel()
  // Started by holding Ctrl+Alt: draw and speak, let go to send
  const hold = !!window.__oneroofHoldMode
  window.__oneroofHoldMode = false

  const host = document.createElement('div')
  host.id = '__oneroof-point'
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;'
  const root = host.attachShadow({ mode: 'open' })
  root.innerHTML = '<style>' +
    ':host{all:initial}' +
    '*{box-sizing:border-box;font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif}' +
    '.dim{position:fixed;inset:0;background:rgba(10,12,20,.12);animation:fade .18s ease-out}' +
    'canvas{position:fixed;inset:0;width:100vw;height:100vh;cursor:crosshair;touch-action:none}' +
    '.hint{position:fixed;top:14px;left:50%;transform:translateX(-50%);display:flex;gap:10px;align-items:center;padding:8px 14px;border-radius:999px;background:#16171c;color:#ececee;font-size:13px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.35);animation:drop .25s cubic-bezier(.2,.9,.3,1.3);pointer-events:none;white-space:nowrap}' +
    '.mic{width:8px;height:8px;border-radius:50%;background:#ff5d5d;box-shadow:0 0 0 0 rgba(255,93,93,.6);animation:pulse 1.2s ease-out infinite}' +
    '@keyframes pulse{to{box-shadow:0 0 0 9px rgba(255,93,93,0)}}' +
    '.hint kbd{font:inherit;font-size:11px;color:#9a9aa1;border:1px solid #34343a;border-radius:6px;padding:1px 6px}' +
    '.ask{position:fixed;width:min(340px,calc(100vw - 24px));padding:10px;border-radius:16px;background:#16171c;box-shadow:0 18px 50px rgba(0,0,0,.45);border:1px solid #2c2d34;animation:pop .22s cubic-bezier(.2,.9,.3,1.3)}' +
    '.ask p{margin:0 4px 8px;color:#9a9aa1;font-size:12px}' +
    '.row{display:flex;gap:8px}' +
    'input{flex:1;min-width:0;padding:10px 12px;border-radius:11px;border:1px solid #34343a;background:#0f1014;color:#ececee;font-size:14px;outline:none}' +
    'input:focus{border-color:#8fb4ff;box-shadow:0 0 0 3px rgba(143,180,255,.18)}' +
    'button{border:0;border-radius:11px;padding:0 14px;background:#8fb4ff;color:#0d1222;font-weight:800;font-size:13px;cursor:pointer}' +
    'button:disabled{opacity:.4;cursor:default}' +
    '.spin{display:inline-block;width:12px;height:12px;margin-right:8px;vertical-align:-1px;border:2px solid #34343a;border-top-color:#8fb4ff;border-radius:50%;animation:turn .8s linear infinite}' +
    '@keyframes turn{to{transform:rotate(360deg)}}' +
    '.toast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);max-width:calc(100vw - 24px);padding:10px 16px;border-radius:12px;background:#16171c;color:#ececee;font-size:13px;font-weight:600;box-shadow:0 12px 34px rgba(0,0,0,.4);animation:rise .25s ease-out}' +
    '@keyframes fade{from{opacity:0}}' +
    '@keyframes drop{from{opacity:0;transform:translate(-50%,-8px)}}' +
    '@keyframes pop{from{opacity:0;transform:scale(.94)}}' +
    '@keyframes rise{from{opacity:0;transform:translate(-50%,8px)}}' +
    // While oneroof or Claude works: a small bubble that follows the cursor, bobbing gently
    '.buddy{position:fixed;left:0;top:0;pointer-events:none;will-change:transform;transition:transform .14s ease-out}' +
    '.buddy>div{display:flex;align-items:center;gap:9px;padding:8px 13px 8px 11px;border-radius:999px;background:#16171c;color:#ececee;font-size:12.5px;font-weight:600;white-space:nowrap;box-shadow:0 10px 28px rgba(0,0,0,.38);border:1px solid #2c2d34;animation:float 2.4s ease-in-out infinite,fade .2s ease-out}' +
    '.dots{display:flex;gap:3px}.dots i{width:5px;height:5px;border-radius:50%;background:#8fb4ff;animation:bob 1s ease-in-out infinite}' +
    '.dots i:nth-child(2){animation-delay:.15s}.dots i:nth-child(3){animation-delay:.3s}' +
    '@keyframes bob{50%{transform:translateY(-4px);opacity:.45}}' +
    '@keyframes float{50%{transform:translateY(-4px)}}' +
    '@media (prefers-reduced-motion:reduce){*{animation:none!important}}' +
    '</style>' +
    '<div class="dim"></div><canvas></canvas>' +
    (hold
      ? '<div class="hint"><span class="mic"></span>Draw and say what to change <kbd>let go of Ctrl+Alt to send</kbd></div>'
      : '<div class="hint">Draw around what you want to change <kbd>Esc</kbd></div>')
  document.documentElement.appendChild(host)

  const canvas = root.querySelector('canvas')
  const hint = root.querySelector('.hint')
  const dim = root.querySelector('.dim')
  const ctx = canvas.getContext('2d')
  const dpr = window.devicePixelRatio || 1
  const fit = () => {
    canvas.width = innerWidth * dpr
    canvas.height = innerHeight * dpr
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }
  fit()

  let points = []
  let drawing = false
  let finished = false

  const draw = (closed) => {
    ctx.clearRect(0, 0, innerWidth, innerHeight)
    if (points.length < 2) return
    ctx.beginPath()
    ctx.moveTo(points[0][0], points[0][1])
    for (const [x, y] of points.slice(1)) ctx.lineTo(x, y)
    if (closed) {
      ctx.closePath()
      ctx.fillStyle = 'rgba(143,180,255,.14)'
      ctx.fill()
    }
    ctx.lineWidth = 3.5
    ctx.lineJoin = ctx.lineCap = 'round'
    ctx.strokeStyle = '#7aa5ff'
    ctx.shadowColor = 'rgba(122,165,255,.8)'
    ctx.shadowBlur = 14
    ctx.stroke()
    ctx.shadowBlur = 0
  }

  // Where the cursor is, so the working bubble can sit beside it
  let mouseX = innerWidth / 2
  let mouseY = innerHeight / 2
  let buddy = null
  const placeBuddy = () => {
    if (!buddy) return
    const w = buddy.offsetWidth || 180
    const h = buddy.offsetHeight || 34
    const x = Math.min(mouseX + 18, innerWidth - w - 8)
    const y = Math.min(mouseY + 18, innerHeight - h - 8)
    buddy.style.transform = 'translate(' + Math.max(8, x) + 'px,' + Math.max(8, y) + 'px)'
  }
  const onMove = (e) => {
    mouseX = e.clientX
    mouseY = e.clientY
    placeBuddy()
  }
  addEventListener('pointermove', onMove, true)

  let finishTimer = 0
  let submitText = null // set once the circle is drawn and the box is up
  let stopListening = null
  let api = null
  const cleanup = () => {
    clearTimeout(finishTimer)
    removeEventListener('keydown', onKey, true)
    removeEventListener('resize', fit)
    removeEventListener('pointermove', onMove, true)
    host.remove()
    // Only forget the handle if it's still ours (a newer drawing may have started)
    if (window.__oneroofPoint === api) delete window.__oneroofPoint
  }
  // Ends this drawing now, whatever state it's in
  const cancel = () => {
    if (!finished) {
      finished = true
      resolve(null)
    }
    cleanup()
  }
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      cancel()
    }
  }
  addEventListener('keydown', onKey, true)
  addEventListener('resize', fit)

  // Is a point inside the drawn shape? (ray casting)
  const inside = (x, y, poly) => {
    let hit = false
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i]
      const [xj, yj] = poly[j]
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit
    }
    return hit
  }

  // What an element is, in a few fields an AI can act on
  const describe = (el, hits) => {
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    const own = [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent.trim())
      .join(' ')
      .trim()
    const text = (own || el.innerText || el.getAttribute('aria-label') || el.getAttribute('alt') || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140)
    const src = el.closest('[data-source],[data-oneroof-source]')
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 6) : []
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || undefined,
      classes: cls.length ? cls : undefined,
      text: text || undefined,
      href: el.getAttribute('href') || undefined,
      src: el.getAttribute('src') || undefined,
      source: src ? src.getAttribute('data-oneroof-source') || src.getAttribute('data-source') : undefined,
      box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      style: {
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        color: cs.color,
        background: cs.backgroundColor,
        padding: cs.padding,
        radius: cs.borderRadius
      },
      html: el.outerHTML.replace(/\s+/g, ' ').slice(0, 260),
      hits
    }
  }

  // Every element under the drawn shape, the likeliest first
  const collect = (poly, bb) => {
    const step = Math.max(6, Math.min(bb.w, bb.h) / 14)
    const count = new Map()
    canvas.style.pointerEvents = 'none'
    host.style.pointerEvents = 'none'
    for (let y = bb.y + step / 2; y < bb.y + bb.h; y += step) {
      for (let x = bb.x + step / 2; x < bb.x + bb.w; x += step) {
        if (!inside(x, y, poly)) continue
        const stack = document.elementsFromPoint(x, y).filter((el) => el !== host && el !== document.documentElement && el !== document.body)
        stack.slice(0, 5).forEach((el, depth) => count.set(el, (count.get(el) || 0) + 1 / (depth + 1)))
      }
    }
    host.style.pointerEvents = ''
    canvas.style.pointerEvents = ''
    const area = bb.w * bb.h
    const scored = [...count].map(([el, hits]) => {
      const r = el.getBoundingClientRect()
      const ratio = (r.width * r.height) / Math.max(1, area)
      // Big wrappers around the whole page say little; prefer things about the circle's size
      const fit = ratio > 4 ? 0.25 : ratio > 1.6 ? 0.6 : 1
      return { el, score: hits * fit }
    })
    scored.sort((a, b) => b.score - a.score)
    return scored.slice(0, 12).map((s) => describe(s.el, Math.round(s.score * 10) / 10))
  }

  // The files this page really uses: Vite marks each stylesheet with its path,
  // and every script, module and stylesheet shows up in the loaded resources
  const loadedFiles = () => {
    const out = new Set()
    document.querySelectorAll('style[data-vite-dev-id]').forEach((s) => out.add(s.getAttribute('data-vite-dev-id')))
    const same = (u) => {
      try {
        const url = new URL(u, location.href)
        return url.origin === location.origin ? decodeURIComponent(url.pathname) : null
      } catch {
        return null
      }
    }
    document.querySelectorAll('link[rel="stylesheet"][href],script[src]').forEach((el) => {
      const p = same(el.getAttribute('href') || el.getAttribute('src'))
      if (p) out.add(p)
    })
    for (const r of performance.getEntriesByType('resource')) {
      const p = same(r.name)
      if (p) out.add(p)
    }
    out.add(decodeURIComponent(location.pathname))
    return [...out].filter(Boolean).slice(0, 600)
  }

  const ask = (bb) => {
    const box = document.createElement('div')
    box.className = 'ask'
    box.innerHTML = '<p>' + (hold ? 'Listening… or type it here' : 'What should change here?') + '</p><div class="row"><input maxlength="500" placeholder="e.g. make this bigger and green"><button disabled>Send</button></div>'
    root.appendChild(box)
    const input = box.querySelector('input')
    const send = box.querySelector('button')
    // Below the circle if it fits, otherwise above, always on screen
    const w = box.offsetWidth
    const h = box.offsetHeight
    let top = bb.y + bb.h + 12
    if (top + h > innerHeight - 8) top = Math.max(8, bb.y - h - 12)
    const left = Math.min(Math.max(8, bb.x + bb.w / 2 - w / 2), innerWidth - w - 8)
    box.style.top = top + 'px'
    box.style.left = left + 'px'
    setTimeout(() => input.focus(), 30)
    input.addEventListener('input', () => (send.disabled = !input.value.trim()))
    const go = () => {
      const request = input.value.trim()
      if (!request || finished) return
      finished = true
      box.remove()
      hint.remove()
      dim.remove()
      const pad = 16
      const crop = {
        x: Math.max(0, Math.floor(bb.x - pad)),
        y: Math.max(0, Math.floor(bb.y - pad)),
        w: Math.ceil(Math.min(innerWidth, bb.x + bb.w + pad) - Math.max(0, bb.x - pad)),
        h: Math.ceil(Math.min(innerHeight, bb.y + bb.h + pad) - Math.max(0, bb.y - pad))
      }
      // Let the browser paint without the box before oneroof takes the picture
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          resolve({
            request,
            url: location.href,
            viewport: { w: innerWidth, h: innerHeight },
            crop,
            candidates: collect(points, bb),
            loaded: loadedFiles()
          })
        )
      )
    }
    send.addEventListener('click', go)
    // What was said, filled in and sent
    submitText = (text) => {
      input.value = text
      send.disabled = !text.trim()
      go()
    }
    stopListening = () => {
      const p = box.querySelector('p')
      if (p) p.textContent = 'What should change here?'
      input.focus()
    }
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') go()
    })
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (finished || root.querySelector('.ask')) return
    drawing = true
    points = [[e.clientX, e.clientY]]
    canvas.setPointerCapture(e.pointerId)
    hint.style.opacity = '0.35'
  })
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return
    const [lx, ly] = points[points.length - 1]
    if (Math.hypot(e.clientX - lx, e.clientY - ly) < 2) return
    points.push([e.clientX, e.clientY])
    draw(false)
  })
  canvas.addEventListener('pointerup', (e) => {
    if (!drawing) return
    drawing = false
    hint.style.opacity = '1'
    let xs = points.map((p) => p[0])
    let ys = points.map((p) => p[1])
    let bb = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }
    // A tap or a tiny scribble: treat it as a small circle around that spot
    if (bb.w < 14 && bb.h < 14) {
      const cx = e.clientX
      const cy = e.clientY
      points = Array.from({ length: 24 }, (_, i) => [cx + 26 * Math.cos((i / 24) * 2 * Math.PI), cy + 26 * Math.sin((i / 24) * 2 * Math.PI)])
      xs = points.map((p) => p[0])
      ys = points.map((p) => p[1])
      bb = { x: Math.min(...xs), y: Math.min(...ys), w: 52, h: 52 }
    }
    draw(true)
    ask(bb)
  })

  api = {
    cancel,
    // Hold mode: what was said. 'sent', or 'no-circle' if nothing was drawn
    submit: (text) => {
      if (finished) return 'done'
      if (!submitText) return 'no-circle'
      if (text && text.trim()) {
        submitText(text.trim())
        return 'sent'
      }
      if (stopListening) stopListening()
      return 'typing'
    },
    // While the speech is being written down
    transcribing: () => {
      const m = root.querySelector('.mic')
      if (m) m.style.background = '#8fb4ff'
      const p = root.querySelector('.ask p')
      if (p) p.textContent = 'Writing down what you said…'
    },
    // While oneroof or Claude works: the circle fades, and a small bubble with
    // bobbing dots follows the cursor. The page stays usable underneath.
    say: (message) => {
      canvas.style.pointerEvents = 'none'
      host.style.pointerEvents = 'none'
      if (dim) dim.style.display = 'none'
      canvas.style.transition = 'opacity .4s'
      canvas.style.opacity = '0.35'
      root.querySelectorAll('.toast').forEach((t) => t.remove())
      if (!buddy) {
        buddy = document.createElement('div')
        buddy.className = 'buddy'
        buddy.setAttribute('role', 'status')
        buddy.innerHTML = '<div><span class="dots"><i></i><i></i><i></i></span><span class="msg"></span></div>'
        root.appendChild(buddy)
      }
      buddy.querySelector('.msg').textContent = message
      placeBuddy()
    },
    // Done: a short note, then everything goes away
    finish: (message) => {
      ctx.clearRect(0, 0, innerWidth, innerHeight)
      canvas.style.pointerEvents = 'none'
      host.style.pointerEvents = 'none'
      if (buddy) {
        buddy.remove()
        buddy = null
      }
      root.querySelectorAll('.toast').forEach((t) => t.remove())
      const t = document.createElement('div')
      t.className = 'toast'
      t.textContent = message
      root.appendChild(t)
      clearTimeout(finishTimer)
      finishTimer = setTimeout(cleanup, 3200)
    }
  }
  window.__oneroofPoint = api
}))()
`
