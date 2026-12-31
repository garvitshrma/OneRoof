// Monaco, the editor inside VS Code, loaded only when the Changes panel needs it.
// Just the editor and simple colouring for many languages: no language servers,
// nothing fetched from the internet.
import * as monaco from 'monaco-editor/editor/editor.api'
// Only what reading and light editing need (the full set is 2 MB more)
import 'monaco-editor/features/find/register'
import 'monaco-editor/features/folding/register'
import 'monaco-editor/features/bracketMatching/register'
import 'monaco-editor/features/clipboard/register'
import 'monaco-editor/features/contextmenu/register'
import 'monaco-editor/features/comment/register'
import 'monaco-editor/features/multicursor/register'
import 'monaco-editor/features/linesOperations/register'
import 'monaco-editor/features/wordHighlighter/register'
import 'monaco-editor/features/wordOperations/register'
import 'monaco-editor/features/cursorUndo/register'
import 'monaco-editor/features/indentation/register'
import 'monaco-editor/features/gotoLine/register'
import 'monaco-editor/features/smartSelect/register'
import 'monaco-editor/features/readOnlyMessage/register'
import 'monaco-editor/features/codicon/register'
import 'monaco-editor/basic-languages/monaco.contribution'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'

self.MonacoEnvironment = { getWorker: () => new EditorWorker() }

const css = (name: string, fallback: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback

// oneroof's own colours, so the editor looks like part of the app
export function defineThemes(): void {
  const well = css('--well', '#111113')
  monaco.editor.defineTheme('oneroof-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': well,
      'editorGutter.background': well,
      'editor.lineHighlightBackground': '#ffffff08',
      'diffEditor.insertedLineBackground': '#5fd38d1c',
      'diffEditor.insertedTextBackground': '#5fd38d33',
      'diffEditor.removedLineBackground': '#ff8a801c',
      'diffEditor.removedTextBackground': '#ff8a8033',
      'diffEditor.unchangedRegionBackground': '#1c1c1f',
      'scrollbarSlider.background': '#ffffff14',
      'scrollbarSlider.hoverBackground': '#ffffff24'
    }
  })
  monaco.editor.defineTheme('oneroof-light', {
    base: 'vs',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': css('--well', '#ffffff'),
      'diffEditor.insertedLineBackground': '#1f9d5514',
      'diffEditor.insertedTextBackground': '#1f9d5530',
      'diffEditor.removedLineBackground': '#d9363614',
      'diffEditor.removedTextBackground': '#d9363630'
    }
  })
}

const LANG: Record<string, string> = {
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  json: 'json',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  vue: 'html',
  svelte: 'html',
  md: 'markdown',
  mdx: 'markdown',
  py: 'python',
  yml: 'yaml',
  yaml: 'yaml',
  sh: 'shell',
  bash: 'shell',
  ps1: 'powershell',
  bat: 'bat',
  cmd: 'bat',
  java: 'java',
  kt: 'kotlin',
  go: 'go',
  rs: 'rust',
  php: 'php',
  rb: 'ruby',
  sql: 'sql',
  xml: 'xml',
  svg: 'xml',
  c: 'cpp',
  h: 'cpp',
  cpp: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  swift: 'swift',
  dart: 'dart',
  toml: 'ini',
  ini: 'ini',
  graphql: 'graphql'
}

export function languageFor(path: string): string {
  const name = path.split('/').pop()?.toLowerCase() ?? ''
  if (name === 'dockerfile') return 'dockerfile'
  return LANG[name.split('.').pop() ?? ''] ?? 'plaintext'
}

export default monaco
