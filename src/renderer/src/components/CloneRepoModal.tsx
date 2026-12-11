import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Lock, LogIn, RefreshCw, Search, X } from 'lucide-react'
import type {
  GitError,
  GitHubAuthError,
  GitHubRepository,
  GitHubUser
} from '../../../shared/ipc'
import { run, syncProject } from '../features/actions'
import { locale } from '../locales'
import {
  githubCloneRepository,
  githubListRepositories,
  githubPickCloneDestination
} from '../services/platform'
import { IconButton } from './IconButton'

function formatGitHubError(error: GitHubAuthError): string {
  switch (error.code) {
    case 'missingClientId':
      return locale.t('github.errors.missingClientId')
    case 'noPendingFlow':
      return locale.t('github.errors.noPendingFlow')
    case 'notAuthenticated':
      return locale.t('github.errors.notAuthenticated')
    case 'invalidUrl':
      return locale.t('github.errors.invalidUrl')
    case 'keychain':
      return locale.t('github.errors.keychain', { message: error.message })
    case 'network':
      return locale.t('github.errors.network', { message: error.message })
    case 'api':
      return locale.t('github.errors.api', { message: error.message })
  }
}

function formatGitError(error: GitError): string {
  switch (error.code) {
    case 'noWorkspace':
      return locale.t('git.errors.noWorkspace')
    case 'gitNotInstalled':
      return locale.t('git.errors.gitNotInstalled')
    case 'notARepository':
      return locale.t('git.errors.notARepository')
    case 'invalidInput':
      return locale.t('git.errors.invalidInput', { message: error.message })
    case 'commandFailed':
      return locale.t('git.errors.commandFailed', { message: error.message })
    case 'io':
      return locale.t('git.errors.io', { message: error.message })
  }
}

export function CloneRepoModal({
  open,
  user,
  onUserChange,
  onOpenAuth,
  onClose
}: {
  open: boolean
  user: GitHubUser | null
  onUserChange: (user: GitHubUser | null) => void
  onOpenAuth: () => void
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [repos, setRepos] = useState<GitHubRepository[]>([])
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [cloningRepo, setCloningRepo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const t = locale.t.bind(locale)

  const handleClose = useCallback(() => {
    if (cloningRepo) return
    setError(null)
    setQuery('')
    onClose()
  }, [cloningRepo, onClose])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  const loadRepositories = useCallback(async () => {
    setLoading(true)
    setError(null)
    const result = await githubListRepositories()
    setLoading(false)
    if (result.ok) {
      setRepos(result.value)
    } else if (result.error.code === 'notAuthenticated') {
      setRepos([])
      onUserChange(null)
    } else {
      setError(formatGitHubError(result.error))
    }
  }, [onUserChange])

  useEffect(() => {
    if (!open || !user) return
    let active = true
    const fetchRepos = async () => {
      setLoading(true)
      setError(null)
      const result = await githubListRepositories()
      if (!active) return
      setLoading(false)
      if (result.ok) {
        setRepos(result.value)
      } else if (result.error.code === 'notAuthenticated') {
        setRepos([])
        onUserChange(null)
      } else {
        setError(formatGitHubError(result.error))
      }
    }
    void fetchRepos()
    return () => {
      active = false
    }
  }, [open, user, onUserChange])

  const filteredRepos = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return repos
    return repos.filter(
      (repo) =>
        repo.fullName.toLowerCase().includes(needle) ||
        (repo.description?.toLowerCase().includes(needle) ?? false)
    )
  }, [repos, query])

  const handleSelectRepo = async (repo: GitHubRepository) => {
    if (cloningRepo) return
    setError(null)
    const dest = await githubPickCloneDestination()
    if (!dest.ok) {
      setError(formatGitError(dest.error))
      return
    }
    if (!dest.value) return

    setCloningRepo(repo.fullName)
    const result = await githubCloneRepository({
      cloneUrl: repo.cloneUrl,
      name: repo.name,
      parentDir: dest.value
    })
    if (!result.ok) {
      setCloningRepo(null)
      setError(formatGitError(result.error))
      return
    }

    await run(() => syncProject())
    setCloningRepo(null)
    setQuery('')
    onClose()
  }

  return (
    <dialog
      ref={dialogRef}
      className="noir-dialog github-dialog github-clone-dialog"
      aria-labelledby="clone-dialog-title"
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
        <h2 id="clone-dialog-title">{t('github.clone.title')}</h2>
        <div className="github-dialog-header-actions">
          {user && !cloningRepo && (
            <IconButton
              label={t('github.clone.refresh')}
              disabled={loading}
              onClick={() => void loadRepositories()}
            >
              <RefreshCw size={14} />
            </IconButton>
          )}
          <IconButton
            label={t('close')}
            disabled={Boolean(cloningRepo)}
            onClick={handleClose}
          >
            <X size={15} />
          </IconButton>
        </div>
      </div>

      {error && (
        <div className="github-error" role="alert">
          {error}
        </div>
      )}

      {!user ? (
        <div className="github-signed-out">
          <p className="github-muted">{t('github.clone.notAuthenticated')}</p>
          <button
            type="button"
            className="github-button-primary"
            onClick={() => {
              onClose()
              onOpenAuth()
            }}
          >
            <LogIn size={14} />
            <span>{t('github.signIn')}</span>
          </button>
        </div>
      ) : cloningRepo ? (
        <div className="github-clone-status" role="status">
          <Loader2 size={16} className="github-clone-spinner" />
          <span>{t('github.clone.cloning', { repo: cloningRepo })}</span>
        </div>
      ) : (
        <div className="github-clone-body">
          <div className="github-clone-search">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('github.clone.searchPlaceholder')}
              aria-label={t('github.clone.searchPlaceholder')}
              autoFocus
            />
          </div>

          {loading ? (
            <p className="github-muted">{t('github.clone.loading')}</p>
          ) : repos.length === 0 ? (
            <p className="github-muted">{t('github.clone.empty')}</p>
          ) : filteredRepos.length === 0 ? (
            <p className="github-muted">{t('github.clone.noMatch')}</p>
          ) : (
            <ul className="github-repo-list">
              {filteredRepos.map((repo) => (
                <li key={repo.fullName}>
                  <button
                    type="button"
                    className="github-repo-item"
                    onClick={() => void handleSelectRepo(repo)}
                  >
                    <div className="github-repo-row">
                      <span className="github-repo-name">{repo.fullName}</span>
                      {repo.private && (
                        <span className="github-repo-badge">
                          <Lock size={10} aria-hidden="true" />
                          <span>{t('github.clone.private')}</span>
                        </span>
                      )}
                    </div>
                    {repo.description && (
                      <div className="github-repo-desc">{repo.description}</div>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </dialog>
  )
}
