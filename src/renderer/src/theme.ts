import { useSyncExternalStore } from 'react'

// Light, dark, or whatever Windows is set to. Remembered on this computer.
export type ThemeChoice = 'dark' | 'light' | 'system'
export type Theme = 'dark' | 'light'

const KEY = 'oneroof.theme'
const listeners = new Set<() => void>()
const media = window.matchMedia('(prefers-color-scheme: light)')

export function themeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'system' ? v : 'dark'
  } catch {
    return 'dark'
  }
}

export const resolveTheme = (c: ThemeChoice = themeChoice()): Theme =>
  c === 'system' ? (media.matches ? 'light' : 'dark') : c

let current: Theme = resolveTheme()

function apply(): void {
  current = resolveTheme()
  document.documentElement.dataset.theme = current
  window.oneroof?.app?.setTheme(current) // title bar buttons follow
  listeners.forEach((l) => l())
}

export function setThemeChoice(c: ThemeChoice): void {
  try {
    localStorage.setItem(KEY, c)
  } catch {
    // not remembered, but still applied now
  }
  apply()
}

// Call once at start (main window only; the quick tab stays dark)
export function startTheme(): void {
  apply()
  media.addEventListener('change', () => {
    if (themeChoice() === 'system') apply()
  })
}

export const useTheme = (): Theme =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => current
  )
