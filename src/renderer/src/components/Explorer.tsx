import {
  ChevronDown,
  ChevronRight,
  FilePlus,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  RefreshCw
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react'
import type { Entry } from '../../../shared/ipc'
import {
  createEntry,
  execute,
  loadDirectory,
  openPath,
  renameEntry,
  run,
  toggleFolder,
  trashEntry
} from '../features/actions'
import { within } from '../features/client'
import { countDiagnostics } from '../features/lsp'
import { locale } from '../locales'
import { useSession } from '../stores/session'
import { FileIcon } from './FileIcon'
import { IconButton } from './IconButton'

const rowHeight = 28
type Row = { entry: Entry; parent: string; depth: number }
type Context = { row?: Row; parent: string; x: number; y: number }
type NameRequest = {
  kind: 'file' | 'directory' | 'rename'
  parent: string
  entry?: Entry
}

export function Explorer() {
  const t = locale.t.bind(locale)
  const project = useSession((state) => state.project)
  const directories = useSession((state) => state.directories)
  const expanded = useSession((state) => state.expanded)
  const diagnostics = useSession((state) => state.diagnostics)
  const dotfiles = useSession(
    (state) => state.settings.preferences.showDotfiles
  )
  const activePath = useSession(
    (state) => state.tabs.find((tab) => tab.id === state.active)?.file.path
  )
  const viewport = useRef<HTMLDivElement>(null)
  const [offset, setOffset] = useState(0)
  const [height, setHeight] = useState(640)
  const [context, setContext] = useState<Context>()
  const [nameRequest, setNameRequest] = useState<NameRequest>()

  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const observer = new ResizeObserver(() => setHeight(element.clientHeight))
    observer.observe(element)
    return () => observer.disconnect()
  }, [project])

  const open = useMemo(() => new Set(expanded), [expanded])
  const { diagnosticFiles, diagnosticMap } = useMemo(() => {
    const files: Array<{ path: string; errors: number; warnings: number }> = []
    const map = new Map<string, { errors: number; warnings: number }>()
    for (const [path, items] of Object.entries(diagnostics)) {
      const counts = countDiagnostics(items)
      if (counts.errors > 0 || counts.warnings > 0) {
        files.push({ path, ...counts })
        map.set(path, counts)
      }
    }
    return { diagnosticFiles: files, diagnosticMap: map }
  }, [diagnostics])
  const rows = useMemo(() => {
    const result: Row[] = []
    function append(path: string, depth: number) {
      for (const entry of directories[path]?.entries ?? []) {
        if (!dotfiles && entry.name.startsWith('.')) continue
        result.push({ entry, parent: path, depth })
        if (entry.kind === 'directory' && open.has(entry.path))
          append(entry.path, depth + 1)
      }
    }
    if (project) append(project.path, 0)
    return result
  }, [directories, dotfiles, open, project])
  const first = Math.max(
    0,
    Math.min(rows.length - 1, Math.floor(offset / rowHeight)) - 8
  )
  const last = first + Math.ceil(height / rowHeight) + 17

  function menu(event: MouseEvent | KeyboardEvent, parent: string, row?: Row) {
    event.preventDefault()
    event.stopPropagation()
    const x =
      ('clientX' in event ? event.clientX : 0) ||
      event.currentTarget.getBoundingClientRect().left
    const y =
      ('clientY' in event ? event.clientY : 0) ||
      event.currentTarget.getBoundingClientRect().bottom
    setContext({
      parent,
      row,
      x: Math.max(4, Math.min(x, window.innerWidth - 206)),
      y: Math.max(4, Math.min(y, window.innerHeight - 162))
    })
  }

  return (
    <aside className="explorer" aria-label={t('explorer')}>
      <div className="explorer-heading">
        <h2>{t('explorer')}</h2>
        {project && (
          <div className="explorer-tools">
            <IconButton
              label={t('newFile')}
              onClick={() =>
                setNameRequest({ kind: 'file', parent: project.path })
              }
            >
              <FilePlus />
            </IconButton>
            <IconButton
              label={t('newFolder')}
              onClick={() =>
                setNameRequest({ kind: 'directory', parent: project.path })
              }
            >
              <FolderPlus />
            </IconButton>
            <IconButton
              label={t('refresh')}
              onClick={() =>
                void run(async () => {
                  await Promise.all(
                    [project.path, ...expanded].map(loadDirectory)
                  )
                })
              }
            >
              <RefreshCw />
            </IconButton>
          </div>
        )}
      </div>
      {project ? (
        <>
          <div
            className="project-heading"
            onContextMenu={(event) => menu(event, project.path)}
          >
            <FolderOpen size={15} />
            <span title={project.path}>{project.name}</span>
            <IconButton
              label={t('menu')}
              onClick={(event) => menu(event, project.path)}
            >
              <MoreHorizontal />
            </IconButton>
          </div>
          <div
            className="tree"
            ref={viewport}
            onScroll={(event) => setOffset(event.currentTarget.scrollTop)}
            onContextMenu={(event) => menu(event, project.path)}
          >
            {rows.length ? (
              <div
                className="tree-space"
                style={{ height: rows.length * rowHeight }}
              >
                {rows.slice(first, last).map((row, index) => {
                  const { entry, parent, depth } = row
                  const directory = entry.kind === 'directory'
                  const expanded = open.has(entry.path)
                  let dirError = false
                  let dirWarning = false
                  if (directory) {
                    for (const item of diagnosticFiles) {
                      if (!within(entry.path, item.path)) continue
                      if (item.errors > 0) {
                        dirError = true
                        break
                      }
                      if (item.warnings > 0) dirWarning = true
                    }
                  }
                  const fileCounts = directory
                    ? undefined
                    : diagnosticMap.get(entry.path)
                  const symbol = (
                    <FileIcon
                      name={entry.name}
                      kind={entry.kind}
                      expanded={expanded}
                      size={directory ? 15 : 14}
                    />
                  )
                  return (
                    <button
                      type="button"
                      key={entry.path}
                      title={
                        entry.kind === 'link' ? t('blockedLink') : entry.path
                      }
                      aria-expanded={directory ? expanded : undefined}
                      aria-current={
                        activePath === entry.path ? 'true' : undefined
                      }
                      aria-disabled={entry.kind === 'link' || undefined}
                      className="tree-row"
                      style={
                        {
                          top: (first + index) * rowHeight,
                          '--depth': depth
                        } as CSSProperties
                      }
                      onContextMenu={(event) =>
                        menu(event, directory ? entry.path : parent, row)
                      }
                      onKeyDown={(event) => {
                        if (
                          event.key === 'ContextMenu' ||
                          (event.key === 'F10' && event.shiftKey)
                        )
                          menu(event, directory ? entry.path : parent, row)
                      }}
                      onClick={() => {
                        if (entry.kind === 'link') return
                        void run(() =>
                          directory
                            ? toggleFolder(entry.path)
                            : openPath(entry.path)
                        )
                      }}
                    >
                      <span className="tree-disclosure">
                        {directory &&
                          (expanded ? (
                            <ChevronDown size={13} />
                          ) : (
                            <ChevronRight size={13} />
                          ))}
                      </span>
                      {symbol}
                      <span className="tree-label">{entry.name}</span>
                      {directory ? (
                        (dirError || dirWarning) && (
                          <i
                            className={`tree-diagnostic tree-diagnostic-dot ${dirError ? 'is-error' : 'is-warning'}`}
                            aria-hidden="true"
                          />
                        )
                      ) : fileCounts && fileCounts.errors > 0 ? (
                        <span
                          className="tree-diagnostic tree-diagnostic-count"
                          aria-hidden="true"
                        >
                          {fileCounts.errors}
                        </span>
                      ) : (
                        fileCounts &&
                        fileCounts.warnings > 0 && (
                          <i
                            className="tree-diagnostic tree-diagnostic-dot is-warning"
                            aria-hidden="true"
                          />
                        )
                      )}
                    </button>
                  )
                })}
              </div>
            ) : (
              !directories[project.path]?.loading && (
                <p className="explorer-empty">
                  {directories[project.path]?.error
                    ? t(`error.${directories[project.path]?.error}`)
                    : t('emptyFolder')}
                </p>
              )
            )}
          </div>
        </>
      ) : (
        <div className="explorer-empty">
          <p>{t('emptyExplorer')}</p>
          <button
            className="button"
            onClick={() => void run(() => execute('openFolder'))}
          >
            {t('openFolder')}
          </button>
        </div>
      )}
      {context && (
        <ContextMenu
          context={context}
          close={() => setContext(undefined)}
          request={setNameRequest}
        />
      )}
      {nameRequest && (
        <NameDialog
          request={nameRequest}
          close={() => setNameRequest(undefined)}
        />
      )}
    </aside>
  )
}

function ContextMenu({
  context,
  close,
  request
}: {
  context: Context
  close: () => void
  request: (request: NameRequest) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const t = locale.t.bind(locale)
  useEffect(() => {
    const origin = document.activeElement
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target))
        close()
    }
    document.addEventListener('pointerdown', dismiss)
    ref.current?.querySelector('button')?.focus()
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      if (
        origin instanceof HTMLElement &&
        document.activeElement === document.body
      )
        origin.focus()
    }
  }, [close])
  const select = (action: () => void) => {
    close()
    action()
  }
  const { row, parent, x, y } = context
  return (
    <div
      ref={ref}
      className="context-menu"
      aria-label={t('menu')}
      style={{ left: x, top: y }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          close()
        }
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        const buttons = Array.from(
          ref.current?.querySelectorAll('button') ?? []
        )
        const index = buttons.findIndex((button) => button === event.target)
        const shift = event.key === 'ArrowUp' ? -1 : 1
        buttons[(index + shift + buttons.length) % buttons.length]?.focus()
        event.preventDefault()
      }}
    >
      <button onClick={() => select(() => request({ kind: 'file', parent }))}>
        {t('newFile')}
      </button>
      <button
        onClick={() => select(() => request({ kind: 'directory', parent }))}
      >
        {t('newFolder')}
      </button>
      {row && row.entry.kind !== 'link' && (
        <>
          <hr />
          <button
            onClick={() =>
              select(() =>
                request({
                  kind: 'rename',
                  parent: row.parent,
                  entry: row.entry
                })
              )
            }
          >
            {t('rename')}
          </button>
          <button
            onClick={() =>
              select(() => {
                void run(() => trashEntry(row.entry, row.parent))
              })
            }
          >
            {t('trash')}
          </button>
        </>
      )}
    </div>
  )
}

function NameDialog({
  request,
  close
}: {
  request: NameRequest
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const t = locale.t.bind(locale)
  const title = t(
    request.kind === 'file'
      ? 'newFile'
      : request.kind === 'directory'
        ? 'newFolder'
        : 'rename'
  )
  useEffect(() => {
    const element = ref.current
    element?.showModal()
    field.current?.select()
    return () => element?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="name-dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const name = field.current?.value ?? ''
          if (!name) return
          const { kind, parent, entry } = request
          close()
          void run(() =>
            kind === 'rename'
              ? entry
                ? renameEntry(entry, parent, name)
                : undefined
              : createEntry(parent, name, kind)
          )
        }}
      >
        <h2>{title}</h2>
        <label>
          {t(
            request.kind === 'directory' || request.entry?.kind === 'directory'
              ? 'folderName'
              : 'fileName'
          )}
          <input
            ref={field}
            required
            maxLength={255}
            defaultValue={request.entry?.name}
          />
        </label>
        <div className="form-actions">
          <button type="button" className="button" onClick={close}>
            {t('cancel')}
          </button>
          <button type="submit" className="button button-primary">
            {t(request.kind === 'rename' ? 'rename' : 'create')}
          </button>
        </div>
      </form>
    </dialog>
  )
}
