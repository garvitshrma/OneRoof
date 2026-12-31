import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import * as cmd from '../commands'
import { setChangesOpen } from '../stores/changes'
import { confirmDialog } from './confirm'
import { useTheme } from '../theme'
import type { CodeHandle } from './changes/CodeView'

// The Changes panel: what changed in this project since its last save to
// GitHub, file by file. Click a file to see its changes; Edit, ask Claude about
// it, open it in your own editor, or put it back. Then save to GitHub from here.

// Monaco is big: it loads the first time a file is opened, not when oneroof starts
const CodeView = lazy(() => import('./changes/CodeView'))

type List = Awaited<ReturnType<typeof window.oneroof.changes.list>>
type File = List['files'][number]
type Versions = Awaited<ReturnType<typeof window.oneroof.changes.file>>

const KIND = {
  added: { label: 'New', short: 'N' },
  changed: { label: 'Changed', short: 'C' },
  removed: { label: 'Deleted', short: 'D' }
} as const

const errText = (e: unknown): string =>
  String(e instanceof Error ? e.message : e).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  )

const split = (path: string): { dir: string; name: string } => {
  const i = path.lastIndexOf('/')
  return i < 0 ? { dir: '', name: path } : { dir: path.slice(0, i + 1), name: path.slice(i + 1) }
}

function Counts({ f }: { f: File }): React.JSX.Element | null {
  if (f.secret) return <span className="chg-note">keys hidden</span>
  if (f.binary) return <span className="chg-note">picture or file</span>
  if (!f.added && !f.removed) return null
  return (
    <span className="chg-counts">
      {f.added > 0 && <span className="chg-plus">+{f.added}</span>}
      {f.removed > 0 && <span className="chg-minus">−{f.removed}</span>}
    </span>
  )
}

export default function ChangesPanel({
  folder,
  githubId
}: {
  folder: string | null
  githubId: string | null
}): React.JSX.Element {
  const theme = useTheme()
  const [list, setList] = useState<List | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null) // the file being looked at
  const [file, setFile] = useState<Versions | null>(null)
  const [mode, setMode] = useState<'diff' | 'file'>('diff')
  const [editing, setEditing] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [asking, setAsking] = useState(false)
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState<string | null>(null) // what's happening, in words
  const [said, setSaid] = useState<{ text: string; error?: boolean } | null>(null)
  const [note, setNote] = useState('')
  const [noteByOneroof, setNoteByOneroof] = useState(false)
  const code = useRef<CodeHandle | null>(null)

  const refresh = useCallback((): Promise<void> => {
    if (!folder) return Promise.resolve()
    return window.oneroof.changes
      .list(folder)
      .then((l) => {
        setList(l)
        setListError(null)
      })
      .catch((e) => setListError(errText(e)))
  }, [folder])

  // The list stays fresh while the panel is open (Claude or your editor may change files)
  useEffect(() => {
    void refresh()
    const t = setInterval(() => {
      if (!document.hidden) void refresh()
    }, 4000)
    const onFocus = (): void => void refresh()
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(t)
      window.removeEventListener('focus', onFocus)
    }
  }, [refresh])

  const load = useCallback(
    (path: string): Promise<void> => {
      if (!folder) return Promise.resolve()
      return window.oneroof.changes
        .file(folder, path)
        .then(setFile)
        .catch((e) => setSaid({ text: errText(e), error: true }))
    },
    [folder]
  )

  const leaveEditing = async (): Promise<boolean> => {
    if (!editing || !dirty) return true
    return confirmDialog({
      title: 'Leave without saving?',
      body: 'Your edits to this file will be lost.',
      confirmLabel: 'Leave',
      danger: true
    })
  }

  const openFile = async (path: string | null): Promise<void> => {
    if (!(await leaveEditing())) return
    setEditing(false)
    setDirty(false)
    setAsking(false)
    setSaid(null)
    setFile(null)
    setOpen(path)
    if (path) void load(path)
  }

  // Esc goes back to the list, or closes the panel
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || document.querySelector('.confirm-backdrop, [role="dialog"]')) return
      if ((e.target as HTMLElement)?.closest?.('.monaco-editor') && editing) return
      if (open) void openFile(null)
      else setChangesOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const save = async (text: string): Promise<void> => {
    if (!folder || !open) return
    setBusy('Saving…')
    try {
      await window.oneroof.changes.save(folder, open, text)
      setEditing(false)
      setDirty(false)
      setSaid({ text: 'Saved to your computer.' })
      await Promise.all([load(open), refresh()])
    } catch (e) {
      setSaid({ text: errText(e), error: true })
    } finally {
      setBusy(null)
    }
  }

  const undo = async (): Promise<void> => {
    if (!folder || !open || !file) return
    const { name } = split(open)
    const yes = await confirmDialog(
      file.kind === 'added'
        ? {
            title: `Remove ${name}?`,
            body: `${name} is new since your last save. Undoing removes it: it goes to the Recycle Bin, so you can get it back.`,
            confirmLabel: 'Remove it',
            danger: true
          }
        : {
            title: `Undo changes to ${name}?`,
            body: 'It goes back to how it was at your last save to GitHub. The version you have now goes to the Recycle Bin, so you can get it back.',
            confirmLabel: 'Undo changes',
            danger: true
          }
    )
    if (!yes) return
    setBusy('Undoing…')
    try {
      await window.oneroof.changes.undo(folder, open)
      setEditing(false)
      setDirty(false)
      setOpen(null)
      setFile(null)
      setSaid({ text: `${name} is back to how it was. The other version is in the Recycle Bin.` })
      await refresh()
    } catch (e) {
      setSaid({ text: errText(e), error: true })
    } finally {
      setBusy(null)
    }
  }

  const openInEditor = async (): Promise<void> => {
    if (!folder || !open) return
    try {
      const where = await window.oneroof.changes.openInEditor(folder, open)
      setSaid({ text: `Opened in ${where}.` })
    } catch (e) {
      setSaid({ text: errText(e), error: true })
    }
  }

  const askClaude = async (): Promise<void> => {
    if (!folder || !open) return
    try {
      await window.oneroof.changes.askClaude(folder, open, question)
      setQuestion('')
      setAsking(false)
    } catch (e) {
      setSaid({ text: errText(e), error: true })
    }
  }

  const writeNote = async (): Promise<void> => {
    if (!folder) return
    setBusy('Writing a note…')
    try {
      const r = await window.oneroof.github.suggestMessage(folder)
      if (r.message) {
        setNote(r.message)
        setNoteByOneroof(true)
      }
    } catch (e) {
      setSaid({ text: errText(e), error: true })
    } finally {
      setBusy(null)
    }
  }

  const saveToGithub = async (): Promise<void> => {
    if (!githubId || !(await leaveEditing())) return
    setBusy('Saving to GitHub…')
    setSaid(null)
    try {
      const message = note.trim()
      await cmd.run('github.push', {
        blockId: githubId,
        ...(message ? { message, noteByOneroof } : {})
      })
      setNote('')
      setNoteByOneroof(false)
      setEditing(false)
      setOpen(null)
      setFile(null)
      setSaid({ text: 'Saved to GitHub.' })
      await refresh()
    } catch (e) {
      setSaid({ text: errText(e), error: true })
    } finally {
      setBusy(null)
    }
  }

  const files = list?.files ?? []
  const current = open ? files.find((f) => f.path === open) : undefined
  const kind = file?.kind ?? current?.kind ?? 'changed'
  const viewable = file && !file.secret && !file.binary && !file.tooBig
  // A new or deleted file has nothing to compare with: show it whole
  const shown = kind === 'changed' ? mode : 'file'

  let body: React.JSX.Element
  if (!folder) {
    body = <p className="chg-empty">Open a project with a Code block to see what changed in it.</p>
  } else if (listError) {
    body = <p className="chg-empty chg-error">{listError}</p>
  } else if (!list) {
    body = <p className="chg-empty">Looking…</p>
  } else if (list.noGit) {
    body = (
      <p className="chg-empty">
        This folder hasn&apos;t been saved to GitHub yet, so there&apos;s nothing to compare with.
        Save it once with <b>Put it online</b>, and changes after that show up here.
      </p>
    )
  } else if (!open) {
    body = files.length ? (
      <ul className="chg-list" aria-label="Changed files">
        {files.map((f) => {
          const { dir, name } = split(f.path)
          return (
            <li key={f.path}>
              <button className="chg-row" onClick={() => void openFile(f.path)}>
                <span className={`chg-kind chg-kind--${f.kind}`} title={KIND[f.kind].label}>
                  {KIND[f.kind].short}
                </span>
                <span className="chg-path">
                  <span className="chg-name">{name}</span>
                  {dir && <span className="chg-dir">{dir.replace(/\/$/, '')}</span>}
                </span>
                <Counts f={f} />
              </button>
            </li>
          )
        })}
      </ul>
    ) : (
      <p className="chg-empty">Nothing changed since your last save to GitHub.</p>
    )
  } else {
    body = (
      <div className="chg-file">
        <div className="chg-file-head">
          <button
            className="chg-back"
            onClick={() => void openFile(null)}
            aria-label="Back to all changes"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M10 3 5 8l5 5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <span className={`chg-kind chg-kind--${kind}`}>{KIND[kind].label}</span>
          <span className="chg-file-path" title={open}>
            <span dir="ltr">{open}</span>
          </span>
        </div>
        <div className="chg-tools">
          {viewable && kind === 'changed' && (
            <div className="chg-seg" role="group" aria-label="Show">
              <button aria-pressed={mode === 'diff'} onClick={() => setMode('diff')}>
                Changes
              </button>
              <button aria-pressed={mode === 'file'} onClick={() => setMode('file')}>
                Whole file
              </button>
            </div>
          )}
          <span className="chg-gap" />
          {viewable && kind !== 'removed' && !editing && (
            <button className="chg-btn" onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
          {editing && (
            <>
              <button className="chg-btn" onClick={() => void openFile(open)}>
                Cancel
              </button>
              <button
                className="chg-btn chg-btn--main"
                disabled={!dirty || !!busy}
                onClick={() => {
                  const t = code.current?.text()
                  if (t !== null && t !== undefined) void save(t)
                }}
              >
                Save
              </button>
            </>
          )}
          {!editing && (
            <>
              {kind !== 'removed' && !file?.secret && (
                <button
                  className="chg-btn"
                  aria-expanded={asking}
                  onClick={() => setAsking(!asking)}
                >
                  Ask Claude
                </button>
              )}
              {kind !== 'removed' && (
                <button className="chg-btn" onClick={() => void openInEditor()}>
                  Open in my editor
                </button>
              )}
              {!file?.secret && (
                <button
                  className="chg-btn chg-btn--danger"
                  disabled={!!busy}
                  onClick={() => void undo()}
                >
                  Undo changes
                </button>
              )}
            </>
          )}
        </div>
        {asking && (
          <form
            className="chg-ask"
            onSubmit={(e) => {
              e.preventDefault()
              void askClaude()
            }}
          >
            <input
              autoFocus
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about this file, or leave empty to have Claude explain the changes"
              maxLength={2000}
            />
            <button className="chg-btn chg-btn--main" type="submit">
              Ask
            </button>
          </form>
        )}
        <div className="chg-view">
          {!file ? (
            <p className="chg-empty">Opening…</p>
          ) : file.secret ? (
            <p className="chg-empty">
              This file holds keys, so oneroof doesn&apos;t show it here. Change keys in the Secrets
              block. oneroof never saves .env files to GitHub.
            </p>
          ) : file.binary ? (
            <p className="chg-empty">
              This is a picture or another file that isn&apos;t text, so there are no lines to show.
            </p>
          ) : file.tooBig ? (
            <p className="chg-empty">
              This file is too big to show here. Open it in your editor instead.
            </p>
          ) : (
            <Suspense fallback={<p className="chg-empty">Opening the editor…</p>}>
              <CodeView
                path={file.path}
                before={file.before}
                after={file.after}
                mode={shown}
                editing={editing}
                theme={theme}
                onSave={(t) => void save(t)}
                onDirty={setDirty}
                handleRef={code}
              />
            </Suspense>
          )}
        </div>
      </div>
    )
  }

  const count = files.length
  return (
    <aside className={`changes-panel nokey nowheel${open ? ' is-wide' : ''}`} aria-label="Changes">
      <header className="chg-head">
        <div className="chg-title">
          <strong>Changes</strong>
          <small>
            {!folder || !list || list.noGit
              ? 'Since your last save to GitHub'
              : count
                ? `${count} file${count === 1 ? '' : 's'} changed since your last save`
                : 'Everything is saved'}
          </small>
        </div>
        <button
          className="icon-btn"
          aria-label="Check again"
          data-tip="Check again"
          onClick={() => void refresh()}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <button
          className="icon-btn"
          aria-label="Close the Changes panel"
          onClick={() => setChangesOpen(false)}
        >
          <svg width="12" height="12" viewBox="0 0 10 10" aria-hidden="true">
            <path
              d="M2 2l6 6m0-6-6 6"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </header>

      <div className="chg-body">{body}</div>

      {(busy || said) && (
        <p className={`chg-said${said?.error && !busy ? ' is-error' : ''}`} role="status">
          {busy ?? said?.text}
        </p>
      )}

      {folder && list && !list.noGit && count > 0 && (
        <footer className="chg-foot">
          <textarea
            value={note}
            onChange={(e) => {
              setNote(e.target.value)
              setNoteByOneroof(false)
            }}
            placeholder="What changed? Leave it empty and oneroof writes the note."
            rows={2}
            maxLength={500}
          />
          <div className="chg-foot-row">
            <button className="chg-link" disabled={!!busy} onClick={() => void writeNote()}>
              Write it for me
            </button>
            <span className="chg-gap" />
            {!githubId && <span className="chg-note">Add a GitHub block to save</span>}
            <button
              className="chg-btn chg-btn--main"
              disabled={!githubId || !!busy}
              onClick={() => void saveToGithub()}
            >
              Save to GitHub
            </button>
          </div>
        </footer>
      )}
    </aside>
  )
}
