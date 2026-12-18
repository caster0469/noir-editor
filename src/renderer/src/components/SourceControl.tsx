import {
  AlertCircle,
  Download,
  GitBranch,
  GitBranchPlus,
  Minus,
  Plus,
  RefreshCw,
  X
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  GitBranch as GitBranchInfo,
  GitChange,
  GitChangeStatus,
  GitError,
  GitHubPrListResult,
  GitHubPrRepoInfo,
  GitStatus
} from '../../../shared/ipc'
import { openPath, run } from '../features/actions'
import { formatGitHubError } from '../features/githubError'
import { locale } from '../locales'
import {
  gitBranches,
  gitCheckout,
  gitCommit,
  gitPull,
  gitPush,
  gitStage,
  gitStatus,
  gitUnstage,
  githubCheckoutPullRequest,
  githubListPullRequests,
  githubOpenPullRequestUrl,
  githubPrRepoInfo,
  noir
} from '../services/platform'
import { useSession } from '../stores/session'
import { FileIcon } from './FileIcon'
import { IconButton } from './IconButton'
import { PullRequestsPanel } from './PullRequestsPanel'

function statusBadge(status: GitChangeStatus): string {
  switch (status) {
    case 'modified':
      return 'M'
    case 'added':
      return 'A'
    case 'deleted':
      return 'D'
    case 'renamed':
      return 'R'
    case 'copied':
      return 'C'
    case 'unmerged':
      return 'U'
    case 'untracked':
      return 'U'
  }
}

function fileName(path: string): string {
  const index = path.lastIndexOf('/')
  return index >= 0 ? path.slice(index + 1) : path
}

function parentDir(path: string): string {
  const index = path.lastIndexOf('/')
  return index >= 0 ? path.slice(0, index) : ''
}

function formatGitError(err: GitError): string {
  switch (err.code) {
    case 'noWorkspace':
      return locale.t('git.errors.noWorkspace')
    case 'gitNotInstalled':
      return locale.t('git.errors.gitNotInstalled')
    case 'notARepository':
      return locale.t('git.errors.notARepository')
    case 'invalidInput':
      return locale.t('git.errors.invalidInput', { message: err.message })
    case 'commandFailed':
      return locale.t('git.errors.commandFailed', { message: err.message })
    case 'io':
      return locale.t('git.errors.io', { message: err.message })
  }
}

export function SourceControl({ onCloneRepo }: { onCloneRepo: () => void }) {
  const t = locale.t.bind(locale)
  const project = useSession((state) => state.project)
  const activePath = useSession(
    (state) => state.tabs.find((tab) => tab.id === state.active)?.file.path
  )

  const [activeTab, setActiveTab] = useState<'changes' | 'pullRequests'>(
    'changes'
  )
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [branches, setBranches] = useState<GitBranchInfo[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [creatingBranch, setCreatingBranch] = useState(false)
  const [newBranchName, setNewBranchName] = useState('')
  const [error, setError] = useState<string | null>(null)

  const [prRepoInfo, setPrRepoInfo] = useState<GitHubPrRepoInfo | null>(null)
  const [prList, setPrList] = useState<GitHubPrListResult | null>(null)
  const [prLoading, setPrLoading] = useState(false)

  const mountedRef = useRef(true)
  const busyRef = useRef(false)
  const refreshPromiseRef = useRef<Promise<GitStatus | null> | null>(null)
  const refreshRequestIdRef = useRef(0)
  const lastCompletedRequestIdRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const refreshPullRequests = useCallback(
    async (options?: { force?: boolean }) => {
      setPrLoading(true)
      try {
        const cacheKey = project?.path ?? ''
        const [repoResult, listResult] = await Promise.all([
          githubPrRepoInfo({ cacheKey, force: options?.force }),
          githubListPullRequests({ cacheKey, force: options?.force })
        ])
        if (!mountedRef.current) return
        if (!repoResult.ok) {
          setError(formatGitHubError(repoResult.error))
        } else {
          setPrRepoInfo(repoResult.value)
        }
        if (!listResult.ok) {
          setError(formatGitHubError(listResult.error))
        } else {
          setPrList(listResult.value)
        }
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (mountedRef.current) {
          setPrLoading(false)
        }
      }
    },
    [project?.path]
  )

  const refresh = useCallback(async (): Promise<GitStatus | null> => {
    refreshRequestIdRef.current += 1
    if (refreshPromiseRef.current) {
      return refreshPromiseRef.current
    }

    const task = (async (): Promise<GitStatus | null> => {
      let latestStatus: GitStatus | null = null
      while (
        mountedRef.current &&
        lastCompletedRequestIdRef.current < refreshRequestIdRef.current
      ) {
        const requestId = refreshRequestIdRef.current
        try {
          const statusResult = await gitStatus()
          if (!mountedRef.current) return null
          if (requestId !== refreshRequestIdRef.current) {
            continue
          }
          if (!statusResult.ok) {
            lastCompletedRequestIdRef.current = requestId
            setError(formatGitError(statusResult.error))
            latestStatus = null
            continue
          }
          if (statusResult.value.state === 'ready') {
            const branchesResult = await gitBranches()
            if (!mountedRef.current) return null
            if (requestId !== refreshRequestIdRef.current) {
              continue
            }
            lastCompletedRequestIdRef.current = requestId
            setStatus(statusResult.value)
            if (branchesResult.ok) {
              setBranches(branchesResult.value)
            }
            latestStatus = statusResult.value
          } else {
            lastCompletedRequestIdRef.current = requestId
            setStatus(statusResult.value)
            setBranches([])
            setPrRepoInfo(null)
            setPrList(null)
            latestStatus = statusResult.value
          }
        } catch (err) {
          if (!mountedRef.current) return null
          if (requestId !== refreshRequestIdRef.current) {
            continue
          }
          lastCompletedRequestIdRef.current = requestId
          setError(err instanceof Error ? err.message : String(err))
          latestStatus = null
        }
      }
      return latestStatus
    })()

    refreshPromiseRef.current = task
    try {
      return await task
    } finally {
      if (refreshPromiseRef.current === task) {
        refreshPromiseRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [project?.path, refresh])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let dispose: (() => void) | undefined
    let active = true

    void noir
      .on('filesChanged', () => {
        if (!active || busyRef.current) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          if (!active || busyRef.current) return
          void refresh()
        }, 400)
      })
      .then((unlisten) => {
        if (active) dispose = unlisten
        else unlisten()
      })
      .catch(() => {
        // Ignore watch subscription errors in non-Tauri environments.
      })

    return () => {
      active = false
      if (timer) clearTimeout(timer)
      dispose?.()
    }
  }, [refresh])

  const stagedChanges = useMemo(
    () => status?.changes.filter((change) => change.staged) ?? [],
    [status]
  )
  const unstagedChanges = useMemo(
    () => status?.changes.filter((change) => !change.staged) ?? [],
    [status]
  )

  const branchOptions = useMemo(() => {
    const names = branches.map((branch) => branch.name)
    if (status?.branch && !names.includes(status.branch)) {
      return [status.branch, ...names]
    }
    return names
  }, [branches, status?.branch])

  const isDetachedHead = useMemo(
    () => branches.length > 0 && !branches.some((branch) => branch.current),
    [branches]
  )

  useEffect(() => {
    setPrRepoInfo(null)
    setPrList(null)
    setActiveTab('changes')
  }, [project?.path])

  async function runAction(
    action: () => Promise<{ ok: true } | { ok: false; error: GitError }>
  ) {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    setError(null)
    let ok = false
    try {
      const result = await action()
      ok = result.ok
      if (!result.ok && mountedRef.current) {
        setError(formatGitError(result.error))
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      try {
        await refresh()
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        busyRef.current = false
        if (mountedRef.current) {
          setBusy(false)
        }
      }
    }
    return ok
  }

  function handleSelectTab(tab: 'changes' | 'pullRequests') {
    setActiveTab(tab)
    if (tab === 'pullRequests' && status?.state === 'ready') {
      void refreshPullRequests()
    }
  }

  async function handleRefresh() {
    const nextStatus = await refresh()
    if (activeTab === 'pullRequests' && nextStatus?.state === 'ready') {
      await refreshPullRequests({ force: true })
    }
  }

  async function handleCheckout(branch: string) {
    if (!branch || branch === status?.branch) return
    await runAction(() => gitCheckout(branch, false))
  }

  async function handleCreateBranchByName(name: string): Promise<boolean> {
    const trimmed = name.trim()
    if (!trimmed) return false
    return await runAction(async () => {
      const result = await gitCheckout(trimmed, true)
      return result
    })
  }

  async function handleCreateBranch() {
    const ok = await handleCreateBranchByName(newBranchName)
    if (ok && mountedRef.current) {
      setNewBranchName('')
      setCreatingBranch(false)
    }
  }

  async function handleCommit() {
    if (!message.trim() || stagedChanges.length === 0) return
    await runAction(async () => {
      const result = await gitCommit(message)
      if (result.ok && mountedRef.current) {
        setMessage('')
      }
      return result
    })
  }

  async function handlePrCreated() {
    setError(null)
    await refresh()
    await refreshPullRequests({ force: true })
  }

  async function handleCheckoutPr(headRef: string) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await githubCheckoutPullRequest(headRef)
      if (!result.ok && mountedRef.current) {
        setError(formatGitHubError(result.error))
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      try {
        await refresh()
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        busyRef.current = false
        if (mountedRef.current) {
          setBusy(false)
        }
      }
    }
  }

  async function handleOpenPr(url: string) {
    const result = await githubOpenPullRequestUrl(url)
    if (!result.ok && mountedRef.current) {
      setError(formatGitHubError(result.error))
    }
  }

  function renderChangeRow(change: GitChange) {
    const name = fileName(change.path)
    const dir = parentDir(change.path)
    const isCurrent = activePath === change.fullPath
    return (
      <div
        key={`${change.staged ? 'staged' : 'unstaged'}:${change.path}`}
        className="sc-change-row"
        aria-current={isCurrent ? 'true' : undefined}
      >
        <button
          type="button"
          className="sc-change-main"
          title={change.path}
          onClick={() => void run(() => openPath(change.fullPath))}
        >
          <FileIcon name={name} size={14} />
          <span className="sc-change-name">{name}</span>
          {dir && <span className="sc-change-dir">{dir}</span>}
        </button>
        <span className="sc-change-badge" aria-label={change.status}>
          {statusBadge(change.status)}
        </span>
        <IconButton
          label={t(change.staged ? 'git.unstageFile' : 'git.stageFile')}
          disabled={busy}
          onClick={() =>
            void runAction(() =>
              change.staged
                ? gitUnstage(change.path)
                : gitStage(change.path)
            )
          }
        >
          {change.staged ? <Minus /> : <Plus />}
        </IconButton>
      </div>
    )
  }

  const ready = status?.state === 'ready'

  return (
    <aside className="explorer sc-panel" aria-label={t('git.title')}>
      <div className="explorer-heading">
        <h2>{t('git.title')}</h2>
        <div className="explorer-tools">
          <IconButton
            label={t('git.refresh')}
            disabled={busy || prLoading}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw />
          </IconButton>
        </div>
      </div>

      {error && (
        <div className="sc-error" role="alert">
          <AlertCircle size={14} />
          <span>{error}</span>
          <IconButton label={t('close')} onClick={() => setError(null)}>
            <X />
          </IconButton>
        </div>
      )}

      {!status ? null : status.state === 'noWorkspace' ? (
        <div className="explorer-empty">
          <p>{t('git.noWorkspace')}</p>
          <button
            type="button"
            className="sc-button-secondary sc-empty-action"
            onClick={onCloneRepo}
          >
            <Download size={14} />
            <span>{t('github.clone.action')}</span>
          </button>
        </div>
      ) : status.state === 'gitNotInstalled' ? (
        <div className="explorer-empty">
          <p>{t('git.gitNotInstalled')}</p>
        </div>
      ) : status.state === 'notARepository' ? (
        <div className="explorer-empty">
          <p>{t('git.notARepository')}</p>
        </div>
      ) : (
        ready && (
          <div className="sc-body">
            <div className="sc-tabs" role="tablist" aria-label={t('git.title')}>
              <button
                type="button"
                role="tab"
                className="sc-tab"
                aria-selected={activeTab === 'changes'}
                onClick={() => handleSelectTab('changes')}
              >
                {t('git.pr.changesTab')}
              </button>
              <button
                type="button"
                role="tab"
                className="sc-tab"
                aria-selected={activeTab === 'pullRequests'}
                onClick={() => handleSelectTab('pullRequests')}
              >
                {t('git.pr.tab')}
              </button>
            </div>

            {activeTab === 'pullRequests' ? (
              <PullRequestsPanel
                currentBranch={status.branch}
                isDetachedHead={isDetachedHead}
                repoInfo={prRepoInfo}
                prList={prList}
                loading={prLoading}
                busy={busy}
                onCreateBranch={handleCreateBranchByName}
                onPrCreated={handlePrCreated}
                onCheckoutPr={handleCheckoutPr}
                onOpenUrl={(url) => void handleOpenPr(url)}
                onError={(err) => setError(err)}
              />
            ) : (
              <>
            <div className="sc-branch-bar">
              <div className="sc-branch-select-wrap">
                <GitBranch size={14} aria-hidden="true" />
                <select
                  className="sc-branch-select"
                  aria-label={t('git.branch')}
                  value={status.branch ?? ''}
                  disabled={busy || branchOptions.length === 0}
                  onChange={(event) => void handleCheckout(event.target.value)}
                >
                  {branchOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
              <IconButton
                label={t('git.newBranch')}
                aria-pressed={creatingBranch}
                disabled={busy}
                onClick={() => {
                  setCreatingBranch((prev) => !prev)
                  setNewBranchName('')
                }}
              >
                <GitBranchPlus />
              </IconButton>
            </div>

            {creatingBranch && (
              <div className="sc-new-branch">
                <input
                  type="text"
                  className="sc-input"
                  value={newBranchName}
                  placeholder={t('git.branchPlaceholder')}
                  aria-label={t('git.branchPlaceholder')}
                  disabled={busy}
                  autoFocus
                  onChange={(event) => setNewBranchName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      void handleCreateBranch()
                    } else if (event.key === 'Escape') {
                      setCreatingBranch(false)
                      setNewBranchName('')
                    }
                  }}
                />
                <div className="sc-new-branch-actions">
                  <button
                    type="button"
                    className="sc-button-primary"
                    disabled={busy || !newBranchName.trim()}
                    onClick={() => void handleCreateBranch()}
                  >
                    {t('git.createBranch')}
                  </button>
                  <button
                    type="button"
                    className="sc-button-secondary"
                    disabled={busy}
                    onClick={() => {
                      setCreatingBranch(false)
                      setNewBranchName('')
                    }}
                  >
                    {t('git.cancel')}
                  </button>
                </div>
              </div>
            )}

            <div className="sc-commit-box">
              <textarea
                className="sc-textarea"
                rows={3}
                value={message}
                placeholder={t('git.commitPlaceholder')}
                aria-label={t('git.commitPlaceholder')}
                disabled={busy}
                onChange={(event) => setMessage(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                    event.preventDefault()
                    void handleCommit()
                  }
                }}
              />
              <button
                type="button"
                className="sc-button-primary sc-commit-btn"
                disabled={busy || !message.trim() || stagedChanges.length === 0}
                onClick={() => void handleCommit()}
              >
                {t('git.commit')}
              </button>
              <div className="sc-sync-grid">
                <button
                  type="button"
                  className="sc-button-secondary"
                  disabled={busy}
                  onClick={() => void runAction(() => gitPush())}
                >
                  {t('git.push')}
                </button>
                <button
                  type="button"
                  className="sc-button-secondary"
                  disabled={busy}
                  onClick={() => void runAction(() => gitPull())}
                >
                  {t('git.pull')}
                </button>
              </div>
            </div>

            <div className="sc-changes">
              {stagedChanges.length === 0 && unstagedChanges.length === 0 ? (
                <div className="sc-empty-changes">{t('git.noChanges')}</div>
              ) : (
                <>
                  <section className="sc-section">
                    <div className="sc-section-header">
                      <span className="sc-section-title">
                        {t('git.staged')}
                      </span>
                      <span className="sc-section-count">
                        {stagedChanges.length}
                      </span>
                      {stagedChanges.length > 0 && (
                        <IconButton
                          label={t('git.unstageAll')}
                          disabled={busy}
                          onClick={() => void runAction(() => gitUnstage(null))}
                        >
                          <Minus />
                        </IconButton>
                      )}
                    </div>
                    {stagedChanges.map(renderChangeRow)}
                  </section>

                  <section className="sc-section">
                    <div className="sc-section-header">
                      <span className="sc-section-title">
                        {t('git.unstaged')}
                      </span>
                      <span className="sc-section-count">
                        {unstagedChanges.length}
                      </span>
                      {unstagedChanges.length > 0 && (
                        <IconButton
                          label={t('git.stageAll')}
                          disabled={busy}
                          onClick={() => void runAction(() => gitStage(null))}
                        >
                          <Plus />
                        </IconButton>
                      )}
                    </div>
                    {unstagedChanges.map(renderChangeRow)}
                  </section>
                </>
              )}
            </div>
              </>
            )}
          </div>
        )
      )}
    </aside>
  )
}
