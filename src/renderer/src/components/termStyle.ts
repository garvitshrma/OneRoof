import type { Terminal } from '@xterm/xterm'

// The look of oneroof's terminals (the Claude panel and the terminal drawer)

export const FONT = "'Recursive Mono Casual', 'Cascadia Mono', Consolas, monospace"
// The terminal drawer's own font
export const TERMINAL_FONT = "'JetBrains Mono', 'Cascadia Mono', Consolas, monospace"

const css = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim()

// Terminal colours from oneroof's own theme, so it doesn't look like a separate program
export function termTheme(): NonNullable<ConstructorParameters<typeof Terminal>[0]>['theme'] {
  const light = document.documentElement.dataset.theme === 'light'
  return {
    background: css('--well') || (light ? '#ffffff' : '#111113'),
    foreground: css('--ink') || (light ? '#1d1d22' : '#ececee'),
    cursor: css('--blue') || '#8fb4ff',
    cursorAccent: css('--well') || '#111113',
    selectionBackground: light ? 'rgba(80,120,220,0.25)' : 'rgba(143,180,255,0.28)',
    // Clear, saturated colours: PowerShell and Windows tools use the bright
    // ones a lot (Write-Host -ForegroundColor Red is bright red), so they must
    // read as colours, not as near-white pastels
    black: light ? '#1d1d22' : '#3a3a40',
    brightBlack: light ? '#8a8a92' : '#7c7c85',
    white: light ? '#5c5c64' : '#d4d4d8',
    brightWhite: light ? '#1d1d22' : '#ffffff',
    red: light ? '#cd3131' : '#f0645a',
    brightRed: light ? '#e5484d' : '#ff6e66',
    green: light ? '#148a4b' : '#3fcf7f',
    brightGreen: light ? '#1aa35a' : '#4de68f',
    yellow: light ? '#9a6b00' : '#e8b84a',
    brightYellow: light ? '#b58100' : '#ffd24d',
    blue: light ? '#2f5fd0' : '#5c9cff',
    brightBlue: light ? '#3f6fe0' : '#7fb2ff',
    magenta: light ? '#a13fc4' : '#c678dd',
    brightMagenta: light ? '#b84fd9' : '#dc8cf5',
    cyan: light ? '#0f7f9e' : '#3ec5e0',
    brightCyan: light ? '#1593b5' : '#5fd9f0'
  }
}
