import { ChevronDown, ChevronRight } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SearchHit, SearchResult } from '../../../shared/ipc'
import { openPathAt, run } from '../features/actions'
import { unwrap } from '../features/client'
import { locale } from '../locales'
import { noir } from '../services/platform'
import { useSession } from '../stores/session'
import { FileIcon } from './FileIcon'

type FileGroup = {
  path: string
  name: string
  dir: string
  hits: SearchHit[]
}

function relativeDisplay(fullPath: string, rootPath: string): {
  name: string
  dir: string
} {
  const normalizedFull = fullPath.replace(/\\/g, '/')
  const normalizedRoot = rootPath.replace(/\\/g, '/').replace(/\/+$/, '')
  const rel = normalizedFull.startsWith(`${normalizedRoot}/`)
    ? normalizedFull.slice(normalizedRoot.length + 1)
    : normalizedFull
  const slash = rel.lastIndexOf('/')
  if (slash < 0) return { name: rel, dir: '' }
  return { name: rel.slice(slash + 1), dir: rel.slice(0, slash) }
}

export function WorkspaceSearch() {
  const t = locale.t.bind(locale)
  const project = useSession((state) => state.project)
  const searchFocusTick = useSession((state) => state.searchFocusTick)

  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [searching, setSearching] = useState(false)
  const [result, setResult] = useState<SearchResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})

  const inputRef = useRef<HTMLInputElement>(null)
  const requestIdRef = useRef(0)
  const timerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [searchFocusTick, project?.path])

  useEffect(() => {
    requestIdRef.current += 1
    setResult(null)
    setError(null)
    setCollapsed({})
    setSearching(false)
  }, [project?.path])

  const executeSearch = useCallback(
    async (text: string, matchCase: boolean) => {
      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current)
        timerRef.current = undefined
      }
      const id = ++requestIdRef.current
      if (!project || text.length === 0) {
        setResult(null)
        setError(null)
        setSearching(false)
        return
      }
      setSearching(true)
      setError(null)
      try {
        const next = await unwrap(
          noir.searchWorkspace({ query: text, caseSensitive: matchCase })
        )
        if (requestIdRef.current !== id) return
        setResult(next)
        setCollapsed({})
      } catch {
        if (requestIdRef.current !== id) return
        setError(t('search.error'))
        setResult(null)
      } finally {
        if (requestIdRef.current === id) setSearching(false)
      }
    },
    [project, t]
  )

  useEffect(() => {
    if (!project || query.length === 0) {
      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current)
        timerRef.current = undefined
      }
      requestIdRef.current += 1
      setResult(null)
      setError(null)
      setSearching(false)
      return
    }
    timerRef.current = window.setTimeout(() => {
      void executeSearch(query, caseSensitive)
    }, 250)
    return () => {
      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current)
        timerRef.current = undefined
      }
    }
  }, [query, caseSensitive, project, executeSearch])

  const groups = useMemo<FileGroup[]>(() => {
    if (!result || !project) return []
    const map = new Map<string, FileGroup>()
    for (const hit of result.hits) {
      let group = map.get(hit.path)
      if (!group) {
        const { name, dir } = relativeDisplay(hit.path, project.path)
        group = { path: hit.path, name, dir, hits: [] }
        map.set(hit.path, group)
      }
      group.hits.push(hit)
    }
    return Array.from(map.values())
  }, [result, project])

  return (
    <aside className="explorer workspace-search" aria-label={t('search.title')}>
      <div className="explorer-heading">
        <h2>{t('search.title')}</h2>
      </div>
      {!project ? (
        <div className="explorer-empty">
          <p>{t('search.openProject')}</p>
        </div>
      ) : (
        <>
          <div className="search-controls">
            <div className="search-input-row">
              <input
                ref={inputRef}
                type="search"
                className="search-input"
                value={query}
                placeholder={t('search.placeholder')}
                aria-label={t('search.placeholder')}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void executeSearch(query, caseSensitive)
                  }
                }}
              />
              <button
                type="button"
                className="search-case-toggle"
                aria-pressed={caseSensitive}
                title={t('search.caseSensitive')}
                aria-label={t('search.caseSensitive')}
                onClick={() => setCaseSensitive((prev) => !prev)}
              >
                Aa
              </button>
            </div>
            {searching ? (
              <div className="search-status">{t('search.searching')}</div>
            ) : error ? (
              <div className="search-status" role="alert">
                {error}
              </div>
            ) : result ? (
              <div className="search-status">
                {t('search.summary', {
                  hits: result.hits.length,
                  files: groups.length
                })}
                {result.truncated ? ` · ${t('search.truncated')}` : ''}
              </div>
            ) : null}
          </div>
          <div className="search-results">
            {result && result.hits.length === 0 && !searching && !error ? (
              <p className="search-empty">{t('search.noResults')}</p>
            ) : (
              groups.map((group) => {
                const isCollapsed = Boolean(collapsed[group.path])
                return (
                  <div key={group.path} className="search-group">
                    <button
                      type="button"
                      className="search-file-row"
                      aria-expanded={!isCollapsed}
                      title={group.dir ? `${group.dir}/${group.name}` : group.name}
                      onClick={() =>
                        setCollapsed((prev) => ({
                          ...prev,
                          [group.path]: !prev[group.path]
                        }))
                      }
                    >
                      {isCollapsed ? (
                        <ChevronRight size={14} />
                      ) : (
                        <ChevronDown size={14} />
                      )}
                      <FileIcon name={group.name} size={14} />
                      <span className="search-file-name">{group.name}</span>
                      {group.dir && (
                        <span className="search-file-dir">{group.dir}</span>
                      )}
                      <span className="search-file-count">
                        {group.hits.length}
                      </span>
                    </button>
                    {!isCollapsed &&
                      group.hits.map((hit, index) => (
                        <button
                          key={`${hit.path}:${hit.line}:${hit.column}:${index}`}
                          type="button"
                          className="search-hit"
                          title={hit.preview}
                          onClick={() =>
                            void run(() =>
                              openPathAt(hit.path, hit.line, hit.column)
                            )
                          }
                        >
                          <span className="search-hit-line">{hit.line}</span>
                          <span className="search-hit-preview">
                            {hit.preview}
                          </span>
                        </button>
                      ))}
                  </div>
                )
              })
            )}
          </div>
        </>
      )}
    </aside>
  )
}
