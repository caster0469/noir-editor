import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import type { Project } from '../../../shared/ipc'
import { openPath, run } from '../features/actions'
import { clientError, unwrap } from '../features/client'
import { locale } from '../locales'
import { noir } from '../services/platform'
import { setSession } from '../stores/session'
import { FileIcon } from './FileIcon'
import { IconButton } from './IconButton'

const MAX_RESULTS = 100

function joinWorkspacePath(root: string, relative: string): string {
  const sep = root.includes('\\') && !root.startsWith('/') ? '\\' : '/'
  const base = root.endsWith('/') || root.endsWith('\\') ? root.slice(0, -1) : root
  return `${base}${sep}${sep === '/' ? relative : relative.split('/').join(sep)}`
}

function subsequenceScore(target: string, token: string): number | null {
  let ti = 0
  let first = -1
  let last = -1
  for (let i = 0; i < target.length && ti < token.length; i++) {
    if (target[i] === token[ti]) {
      if (first === -1) first = i
      last = i
      ti++
    }
  }
  if (ti !== token.length) return null
  const span = last - first + 1
  return Math.max(10, 150 - (span - token.length) * 2 - first)
}

function scoreMatch(path: string, tokens: string[]): number | null {
  const lowerPath = path.toLowerCase()
  const slash = lowerPath.lastIndexOf('/')
  const lowerName = slash === -1 ? lowerPath : lowerPath.slice(slash + 1)
  let total = 0

  for (const token of tokens) {
    if (lowerName === token) {
      total += 1200
    } else if (lowerName.startsWith(token)) {
      total += 900
    } else if (lowerName.includes(token)) {
      total += 600
    } else if (lowerPath.includes(token)) {
      total += 300
    } else {
      const sub = subsequenceScore(lowerPath, token)
      if (sub === null) return null
      total += sub
    }
  }
  return total
}

function splitPath(path: string): { name: string; dir: string } {
  const slash = path.lastIndexOf('/')
  if (slash === -1) return { name: path, dir: '' }
  return { name: path.slice(slash + 1), dir: path.slice(0, slash) }
}

export function QuickOpenModal({
  open,
  project,
  onClose
}: {
  open: boolean
  project: Project | null
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const [files, setFiles] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const t = locale.t.bind(locale)

  const handleClose = useCallback(() => {
    setQuery('')
    setSelectedIndex(0)
    setError(null)
    onClose()
  }, [onClose])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      requestAnimationFrame(() => inputRef.current?.focus())
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  const projectPath = project?.path ?? null

  useEffect(() => {
    if (!open || !projectPath) return
    let active = true
    const load = async () => {
      setLoading(true)
      setError(null)
      try {
        const list = await unwrap(noir.workspaceFiles(undefined))
        if (!active) return
        setFiles(list)
        setSelectedIndex(0)
      } catch (err) {
        if (!active) return
        setFiles([])
        setError(locale.t(`error.${clientError(err)}`))
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [open, projectPath])

  const results = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return files.slice(0, MAX_RESULTS)
    const scored: { path: string; score: number }[] = []
    for (const path of files) {
      const score = scoreMatch(path, tokens)
      if (score !== null) scored.push({ path, score })
    }
    scored.sort(
      (a, b) =>
        b.score - a.score ||
        a.path.length - b.path.length ||
        a.path.localeCompare(b.path)
    )
    return scored.slice(0, MAX_RESULTS).map((item) => item.path)
  }, [files, query])

  useEffect(() => {
    setSelectedIndex((current) =>
      results.length === 0 ? 0 : Math.min(current, results.length - 1)
    )
  }, [results.length])

  useEffect(() => {
    if (!open) return
    itemRefs.current[selectedIndex]?.scrollIntoView({ block: 'nearest' })
  }, [open, selectedIndex, results])

  const openSelection = useCallback(
    (relativePath: string) => {
      if (!project) return
      const fullPath = joinWorkspacePath(project.path, relativePath)
      handleClose()
      setSession({ showSettings: false })
      void run(() => openPath(fullPath))
    },
    [handleClose, project]
  )

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (results.length > 0) {
        setSelectedIndex((current) =>
          current + 1 < results.length ? current + 1 : 0
        )
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (results.length > 0) {
        setSelectedIndex((current) =>
          current - 1 >= 0 ? current - 1 : results.length - 1
        )
      }
    } else if (event.key === 'Enter') {
      const target = results[selectedIndex]
      if (target) {
        event.preventDefault()
        openSelection(target)
      }
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="noir-dialog quick-open-dialog"
      aria-labelledby="quick-open-dialog-title"
      onCancel={(event) => {
        event.preventDefault()
        handleClose()
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) {
          handleClose()
        }
      }}
    >
      <div className="noir-dialog-header">
        <h2 id="quick-open-dialog-title">{t('quickOpen.title')}</h2>
        <IconButton label={t('close')} onClick={handleClose}>
          <X size={15} />
        </IconButton>
      </div>
      <div className="quick-open-search">
        <Search size={14} aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          placeholder={t('quickOpen.placeholder')}
          aria-label={t('quickOpen.placeholder')}
          onChange={(event) => {
            setQuery(event.target.value)
            setSelectedIndex(0)
          }}
          onKeyDown={handleKeyDown}
        />
      </div>
      {error && (
        <div className="quick-open-status" role="alert">
          {error}
        </div>
      )}
      {loading ? (
        <div className="quick-open-status">{t('quickOpen.loading')}</div>
      ) : files.length === 0 ? (
        <div className="quick-open-status">{t('quickOpen.empty')}</div>
      ) : results.length === 0 ? (
        <div className="quick-open-status">{t('quickOpen.noMatch')}</div>
      ) : (
        <ul className="quick-open-list" role="listbox">
          {results.map((path, index) => {
            const { name, dir } = splitPath(path)
            const selected = index === selectedIndex
            return (
              <li key={path} role="option" aria-selected={selected}>
                <button
                  ref={(element) => {
                    itemRefs.current[index] = element
                  }}
                  type="button"
                  className={`quick-open-item${selected ? ' is-selected' : ''}`}
                  onMouseEnter={() => setSelectedIndex(index)}
                  onClick={() => openSelection(path)}
                >
                  <FileIcon name={name} size={14} />
                  <span className="quick-open-name">{name}</span>
                  {dir && <span className="quick-open-path">{dir}</span>}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </dialog>
  )
}
