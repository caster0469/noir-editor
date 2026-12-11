import {
  AlertCircle,
  Download,
  ExternalLink,
  GitBranch,
  GitBranchPlus,
  GitPullRequest,
  Minus,
  Plus,
  RefreshCw,
  X
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  GitBranch as GitBranchInfo,
  GitChange,
  GitChangeStatus,
  GitError,
  GitHubAuthError,
  GitHubPrListResult,
  GitStatus
} from '../../../shared/ipc'
import { openPath, run } from '../features/actions'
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
  githubCreatePullRequest,
  githubListPullRequests,
  githubOpenPullRequestUrl,
  noir
} from '../services/platform'
import { useSession } from '../stores/session'
import { FileIcon } from './FileIcon'
import { IconButton } from './IconButton'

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

  const [prList, setPrList] = useState<GitHubPrListResult | null>(null)
  const [prLoading, setPrLoading] = useState(false)
  const [creatingPr, setCreatingPr] = useState(false)
  const [prTitle, setPrTitle] = useState('')
  const [prBody, setPrBody] = useState('')
  const [prBase, setPrBase] = useState('')
  const [prDraft, setPrDraft] = useState(false)

  const formatError = useCallback(
    (err: GitError) => {
      switch (err.code) {
        case 'noWorkspace':
          return t('git.errors.noWorkspace')
        case 'gitNotInstalled':
          return t('git.errors.gitNotInstalled')
        case 'notARepository':
          return t('git.errors.notARepository')
        case 'invalidInput':
          return t('git.errors.invalidInput', { message: err.message })
        case 'commandFailed':
          return t('git.errors.commandFailed', { message: err.message })
        case 'io':
          return t('git.errors.io', { message: err.message })
      }
    },
    [t]
  )

  const formatGitHubError = useCallback(
    (err: GitHubAuthError) => {
      switch (err.code) {
        case 'missingClientId':
          return t('github.errors.missingClientId')
        case 'noPendingFlow':
          return t('github.errors.noPendingFlow')
        case 'notAuthenticated':
          return t('github.errors.notAuthenticated')
        case 'invalidUrl':
          return t('github.errors.invalidUrl')
        case 'keychain':
          return t('github.errors.keychain', { message: err.message })
        case 'network':
          return t('github.errors.network', { message: err.message })
        case 'api':
          return t('github.errors.api', { message: err.message })
      }
    },
    [t]
  )

  const refreshPullRequests = useCallback(async () => {
    setPrLoading(true)
    try {
      const result = await githubListPullRequests()
      if (!result.ok) {
        setError(formatGitHubError(result.error))
        return
      }
      setPrList(result.value)
    } finally {
      setPrLoading(false)
    }
  }, [formatGitHubError])

  const refresh = useCallback(async () => {
    const statusResult = await gitStatus()
    if (!statusResult.ok) {
      setError(formatError(statusResult.error))
      return
    }
    setStatus(statusResult.value)
    if (statusResult.value.state === 'ready') {
      const branchesResult = await gitBranches()
      if (branchesResult.ok) {
        setBranches(branchesResult.value)
      }
    } else {
      setBranches([])
      setPrList(null)
    }
  }, [formatError])

  useEffect(() => {
    void refresh()
  }, [project?.path, refresh])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let dispose: (() => void) | undefined
    let active = true

    void noir
      .on('filesChanged', () => {
        if (!active) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          void refresh()
        }, 250)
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

  useEffect(() => {
    if (status?.state === 'ready' && activeTab === 'pullRequests') {
      void refreshPullRequests()
    }
  }, [activeTab, project?.path, refreshPullRequests, status?.state])

  useEffect(() => {
    if (branchOptions.length === 0) return
    setPrBase((current) => {
      if (current && branchOptions.includes(current)) return current
      if (branchOptions.includes('main')) return 'main'
      if (branchOptions.includes('master')) return 'master'
      const fallback = branchOptions.find((name) => name !== status?.branch)
      return fallback ?? branchOptions[0] ?? ''
    })
  }, [branchOptions, status?.branch])

  async function runAction(action: () => Promise<{ ok: true } | { ok: false; error: GitError }>) {
    setBusy(true)
    setError(null)
    try {
      const result = await action()
      if (!result.ok) {
        setError(formatError(result.error))
      }
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  async function handleRefresh() {
    await refresh()
    if (activeTab === 'pullRequests') {
      await refreshPullRequests()
    }
  }

  async function handleCheckout(branch: string) {
    if (!branch || branch === status?.branch) return
    await runAction(() => gitCheckout(branch, false))
  }

  async function handleCreateBranch() {
    const trimmed = newBranchName.trim()
    if (!trimmed) return
    await runAction(async () => {
      const result = await gitCheckout(trimmed, true)
      if (result.ok) {
        setNewBranchName('')
        setCreatingBranch(false)
      }
      return result
    })
  }

  async function handleCommit() {
    if (!message.trim() || stagedChanges.length === 0) return
    await runAction(async () => {
      const result = await gitCommit(message)
      if (result.ok) {
        setMessage('')
      }
      return result
    })
  }

  async function handleCreatePr() {
    const trimmedTitle = prTitle.trim()
    if (!trimmedTitle || !prBase) return
    setBusy(true)
    setError(null)
    try {
      const result = await githubCreatePullRequest({
        title: trimmedTitle,
        body: prBody,
        base: prBase,
        draft: prDraft
      })
      if (!result.ok) {
        setError(formatGitHubError(result.error))
        return
      }
      setPrTitle('')
      setPrBody('')
      setPrDraft(false)
      setCreatingPr(false)
      await refreshPullRequests()
    } finally {
      setBusy(false)
    }
  }

  async function handleOpenPr(url: string) {
    const result = await githubOpenPullRequestUrl(url)
    if (!result.ok) {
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
                onClick={() => setActiveTab('changes')}
              >
                {t('git.pr.changesTab')}
              </button>
              <button
                type="button"
                role="tab"
                className="sc-tab"
                aria-selected={activeTab === 'pullRequests'}
                onClick={() => setActiveTab('pullRequests')}
              >
                {t('git.pr.tab')}
              </button>
            </div>

            {activeTab === 'pullRequests' ? (
              <div className="sc-pr-body" role="tabpanel">
                {!prList && prLoading ? (
                  <div className="sc-empty-changes">{t('git.pr.loading')}</div>
                ) : prList?.state === 'notAuthenticated' ? (
                  <div className="explorer-empty">
                    <p>{t('git.pr.notAuthenticated')}</p>
                  </div>
                ) : prList?.state === 'notGitHubRemote' ? (
                  <div className="explorer-empty">
                    <p>{t('git.pr.notGitHubRemote')}</p>
                  </div>
                ) : prList?.state === 'ready' ? (
                  <>
                    <div className="sc-pr-toolbar">
                      {prList.owner && prList.repo && (
                        <span className="sc-pr-repo" title={`${prList.owner}/${prList.repo}`}>
                          {prList.owner}/{prList.repo}
                        </span>
                      )}
                      <button
                        type="button"
                        className="sc-button-secondary sc-pr-create-toggle"
                        disabled={busy}
                        aria-expanded={creatingPr}
                        onClick={() => setCreatingPr((prev) => !prev)}
                      >
                        <GitPullRequest size={14} aria-hidden="true" />
                        <span>{t('git.pr.create')}</span>
                      </button>
                    </div>

                    {creatingPr && (
                      <div className="sc-pr-form">
                        <div className="sc-pr-branches">
                          <span className="sc-pr-head" title={status.branch ?? ''}>
                            {t('git.pr.headBranch')}: <strong>{status.branch ?? 'HEAD'}</strong>
                          </span>
                          <label className="sc-pr-base-label">
                            <span>{t('git.pr.baseBranch')}</span>
                            <select
                              className="sc-branch-select sc-pr-base-select"
                              aria-label={t('git.pr.baseBranch')}
                              value={prBase}
                              disabled={busy || branchOptions.length === 0}
                              onChange={(event) => setPrBase(event.target.value)}
                            >
                              {branchOptions.map((name) => (
                                <option key={name} value={name}>
                                  {name}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>

                        <input
                          type="text"
                          className="sc-input"
                          value={prTitle}
                          placeholder={t('git.pr.titlePlaceholder')}
                          aria-label={t('git.pr.titlePlaceholder')}
                          disabled={busy}
                          autoFocus
                          onChange={(event) => setPrTitle(event.target.value)}
                        />

                        <textarea
                          className="sc-textarea"
                          rows={3}
                          value={prBody}
                          placeholder={t('git.pr.bodyPlaceholder')}
                          aria-label={t('git.pr.bodyPlaceholder')}
                          disabled={busy}
                          onChange={(event) => setPrBody(event.target.value)}
                        />

                        <label className="sc-pr-draft-check">
                          <input
                            type="checkbox"
                            checked={prDraft}
                            disabled={busy}
                            onChange={(event) => setPrDraft(event.target.checked)}
                          />
                          <span>{t('git.pr.draft')}</span>
                        </label>

                        <div className="sc-new-branch-actions">
                          <button
                            type="button"
                            className="sc-button-primary"
                            disabled={busy || !prTitle.trim() || !prBase}
                            onClick={() => void handleCreatePr()}
                          >
                            {t('git.pr.submit')}
                          </button>
                          <button
                            type="button"
                            className="sc-button-secondary"
                            disabled={busy}
                            onClick={() => {
                              setCreatingPr(false)
                              setPrTitle('')
                              setPrBody('')
                              setPrDraft(false)
                            }}
                          >
                            {t('git.pr.cancel')}
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="sc-changes">
                      {prList.pullRequests.length === 0 ? (
                        <div className="sc-empty-changes">{t('git.pr.empty')}</div>
                      ) : (
                        prList.pullRequests.map((pr) => (
                          <div key={pr.number} className="sc-pr-row">
                            <button
                              type="button"
                              className="sc-pr-main"
                              title={pr.title}
                              onClick={() => void handleOpenPr(pr.url)}
                            >
                              <div className="sc-pr-title-line">
                                <span className="sc-pr-number">#{pr.number}</span>
                                <span className="sc-pr-title">{pr.title}</span>
                                {pr.draft && (
                                  <span className="sc-pr-draft-badge">
                                    {t('git.pr.draft')}
                                  </span>
                                )}
                              </div>
                              <div className="sc-pr-meta">
                                <span>
                                  {pr.headBranch} → {pr.baseBranch}
                                </span>
                                <span>@{pr.author}</span>
                              </div>
                            </button>
                            <IconButton
                              label={t('git.pr.openInBrowser')}
                              onClick={() => void handleOpenPr(pr.url)}
                            >
                              <ExternalLink />
                            </IconButton>
                          </div>
                        ))
                      )}
                    </div>
                  </>
                ) : null}
              </div>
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
