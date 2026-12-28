import { BrowserWindow, shell } from 'electron'

// Sign-ins open in the user's own browser, where they're usually already signed
// in to Google or GitHub, so approving oneroof is one click. These helpers
// bring oneroof back afterwards.

export async function openInBrowser(url: string): Promise<void> {
  if (!/^https:\/\//.test(url)) throw new Error('Refusing to open a non-https link')
  await shell.openExternal(url)
}

// Put oneroof back in front once a sign-in finished in the browser
export function bringBack(win: BrowserWindow | null | undefined): void {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

// Resolves when the user comes back to this window (after leaving it), or after
// `ms`. Used for steps the browser can't report back on.
export function whenBack(win: BrowserWindow | null | undefined, ms = 15 * 60_000): Promise<void> {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) return resolve()
    let left = !win.isFocused()
    const onBlur = (): void => {
      left = true
    }
    const onFocus = (): void => {
      if (!left) return
      done()
    }
    const timer = setTimeout(() => done(), ms)
    function done(): void {
      clearTimeout(timer)
      if (!win!.isDestroyed()) {
        win!.off('blur', onBlur)
        win!.off('focus', onFocus)
      }
      resolve()
    }
    win.on('blur', onBlur)
    win.on('focus', onFocus)
  })
}
