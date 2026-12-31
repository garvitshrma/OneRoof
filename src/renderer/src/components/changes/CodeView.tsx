import { useEffect, useLayoutEffect, useRef } from 'react'
import monaco, { defineThemes, languageFor } from './monaco'

// One changed file in Monaco: the changes highlighted against the last save, or
// the whole file. Read-only until the person presses Edit.

export type CodeHandle = { text: () => string | null }

type Props = {
  path: string
  before: string | null
  after: string | null
  mode: 'diff' | 'file'
  editing: boolean
  theme: 'dark' | 'light'
  onSave: (text: string) => void
  onDirty: (dirty: boolean) => void
  handleRef: React.RefObject<CodeHandle | null>
}

const OPTIONS: monaco.editor.IEditorOptions = {
  fontFamily: "'Cascadia Mono', Consolas, 'Courier New', monospace",
  fontSize: 13,
  lineHeight: 20,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  automaticLayout: true,
  renderLineHighlight: 'line',
  padding: { top: 10, bottom: 10 },
  scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
  readOnlyMessage: { value: 'Press Edit to change this file' },
  // A plain text box for typing, which every key handler (and the canvas) understands
  editContext: false
}

export default function CodeView(props: Props): React.JSX.Element {
  const { path, before, after, mode, editing, theme, handleRef } = props
  const host = useRef<HTMLDivElement>(null)
  const editable = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  // The latest callbacks, without making the editor again when they change
  const cb = useRef(props)
  useLayoutEffect(() => {
    cb.current = props
  })

  useEffect(() => {
    if (!host.current) return
    defineThemes() // again each time: the colours follow oneroof's light and dark themes
    monaco.editor.setTheme(theme === 'light' ? 'oneroof-light' : 'oneroof-dark')
    const lang = languageFor(path)
    const now = monaco.editor.createModel(after ?? '', lang)
    let original: monaco.editor.ITextModel | null = null
    let dispose: () => void

    if (mode === 'diff') {
      original = monaco.editor.createModel(before ?? '', lang)
      const diff = monaco.editor.createDiffEditor(host.current, {
        ...OPTIONS,
        renderSideBySide: false,
        originalEditable: false,
        readOnly: true,
        renderOverviewRuler: false,
        renderIndicators: true,
        hideUnchangedRegions: { enabled: true, contextLineCount: 3, minimumLineCount: 4 },
        ignoreTrimWhitespace: false
      })
      diff.setModel({ original, modified: now })
      editable.current = diff.getModifiedEditor()
      dispose = () => diff.dispose()
    } else {
      // A deleted file shows what it was
      if (after === null && before !== null) now.setValue(before)
      const ed = monaco.editor.create(host.current, { ...OPTIONS, model: now, readOnly: true })
      editable.current = ed
      dispose = () => ed.dispose()
    }

    const ed = editable.current
    const saved = now.getAlternativeVersionId()
    const changed = now.onDidChangeContent(() =>
      cb.current.onDirty(now.getAlternativeVersionId() !== saved)
    )
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      if (cb.current.editing) cb.current.onSave(now.getValue())
    })
    handleRef.current = { text: () => (editable.current ? now.getValue() : null) }

    return () => {
      changed.dispose()
      dispose()
      now.dispose()
      original?.dispose()
      editable.current = null
      handleRef.current = null
    }
  }, [path, before, after, mode, theme, handleRef])

  // Edit turns the current file editable (never the old version)
  useEffect(() => {
    const ed = editable.current
    if (!ed) return
    ed.updateOptions({ readOnly: !editing })
    if (editing) ed.focus()
  }, [editing, path, before, after, mode, theme])

  return <div className="changes-code" ref={host} />
}
