import {
  ArrowRight,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  X
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type {
  GitHubPrListResult,
  GitHubPrRepoInfo,
  GitHubPullRequest
} from '../../../shared/ipc'
import { formatGitHubError } from '../features/githubError'
import { locale } from '../locales'
import { githubCreatePullRequest } from '../services/platform'
import { IconButton } from './IconButton'

type PullRequestsPanelProps = {
  currentBranch: string | null
  isDetachedHead: boolean
  repoInfo: GitHubPrRepoInfo | null
  prList: GitHubPrListResult | null
  loading: boolean
  busy: boolean
  onCreateBranch: (name: string) => Promise<boolean>
  onPrCreated: (pr: GitHubPullRequest) => Promise<void>
  onCheckoutPr: (headRef: string) => Promise<void>
  onOpenUrl: (url: string) => void
  onError: (message: string) => void
}

export function PullRequestsPanel({
  currentBranch,
  isDetachedHead,
  repoInfo,
  prList,
  loading,
  busy,
  onCreateBranch,
  onPrCreated,
  onCheckoutPr,
  onOpenUrl,
  onError
}: PullRequestsPanelProps) {
  const t = locale.t.bind(locale)

  const [newBranchName, setNewBranchName] = useState('')
  const [prBase, setPrBase] = useState('')
  const [prTitle, setPrTitle] = useState('')
  const [prBody, setPrBody] = useState('')
  const [prDraft, setPrDraft] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [checkingOutRef, setCheckingOutRef] = useState<string | null>(null)
  const [createdPr, setCreatedPr] = useState<GitHubPullRequest | null>(null)

  const defaultBranch = repoInfo?.defaultBranch ?? 'main'

  const baseOptions = useMemo(() => {
    const remoteBranches = repoInfo?.branches ?? []
    const unique: string[] = []
    if (defaultBranch) {
      unique.push(defaultBranch)
    }
    for (const branch of remoteBranches) {
      if (branch && !unique.includes(branch)) {
        unique.push(branch)
      }
    }
    const filtered = currentBranch
      ? unique.filter((branch) => branch !== currentBranch)
      : unique
    return filtered.length > 0 ? filtered : unique
  }, [currentBranch, defaultBranch, repoInfo?.branches])

  useEffect(() => {
    if (baseOptions.length === 0) return
    setPrBase((current) => {
      if (current && baseOptions.includes(current)) {
        return current
      }
      if (baseOptions.includes(defaultBranch)) {
        return defaultBranch
      }
      return baseOptions[0] ?? ''
    })
  }, [baseOptions, defaultBranch])

  const effectiveBase = prBase || defaultBranch
  const isOnBaseBranch =
    isDetachedHead ||
    !currentBranch ||
    currentBranch === defaultBranch ||
    currentBranch === effectiveBase

  async function handleCreateWorkingBranch() {
    const trimmed = newBranchName.trim()
    if (!trimmed) return
    const ok = await onCreateBranch(trimmed)
    if (ok) {
      setNewBranchName('')
    }
  }

  async function handleCreatePr() {
    const trimmedTitle = prTitle.trim()
    if (!trimmedTitle || !effectiveBase) return
    setSubmitting(true)
    try {
      const result = await githubCreatePullRequest({
        title: trimmedTitle,
        body: prBody,
        base: effectiveBase,
        draft: prDraft
      })
      if (!result.ok) {
        onError(formatGitHubError(result.error))
        return
      }
      setPrTitle('')
      setPrBody('')
      setPrDraft(false)
      setCreatedPr(result.value)
      await onPrCreated(result.value)
    } finally {
      setSubmitting(false)
    }
  }

  async function handleCheckout(headRef: string) {
    setCheckingOutRef(headRef)
    try {
      await onCheckoutPr(headRef)
    } finally {
      setCheckingOutRef(null)
    }
  }

  if ((!repoInfo || !prList) && loading) {
    return (
      <div className="sc-pr-body" role="tabpanel">
        <div className="sc-empty-changes">{t('git.pr.loading')}</div>
      </div>
    )
  }

  if (
    repoInfo?.state === 'notAuthenticated' ||
    prList?.state === 'notAuthenticated'
  ) {
    return (
      <div className="sc-pr-body" role="tabpanel">
        <div className="explorer-empty">
          <p>{t('git.pr.notAuthenticated')}</p>
        </div>
      </div>
    )
  }

  if (
    repoInfo?.state === 'notGitHubRemote' ||
    prList?.state === 'notGitHubRemote'
  ) {
    return (
      <div className="sc-pr-body" role="tabpanel">
        <div className="explorer-empty">
          <p>{t('git.pr.notGitHubRemote')}</p>
        </div>
      </div>
    )
  }

  if (repoInfo?.state !== 'ready' || prList?.state !== 'ready') {
    return <div className="sc-pr-body" role="tabpanel" />
  }

  const ownerRepo =
    repoInfo.owner && repoInfo.repo
      ? `${repoInfo.owner}/${repoInfo.repo}`
      : prList.owner && prList.repo
        ? `${prList.owner}/${prList.repo}`
        : null

  return (
    <div className="sc-pr-body" role="tabpanel">
      {ownerRepo && (
        <div className="sc-pr-toolbar">
          <span className="sc-pr-repo" title={ownerRepo}>
            {ownerRepo}
          </span>
        </div>
      )}

      {createdPr && (
        <div className="sc-pr-created" role="status">
          <div className="sc-pr-created-head">
            <span className="sc-pr-created-title">
              {t('git.pr.created', { number: createdPr.number })}
            </span>
            <IconButton label={t('close')} onClick={() => setCreatedPr(null)}>
              <X />
            </IconButton>
          </div>
          <button
            type="button"
            className="sc-button-secondary sc-pr-created-link"
            onClick={() => onOpenUrl(createdPr.htmlUrl)}
          >
            <ExternalLink size={12} aria-hidden="true" />
            <span>{t('git.pr.openInBrowser')}</span>
          </button>
        </div>
      )}

      <div className="sc-pr-create-section">
        {isOnBaseBranch ? (
          <div className="sc-pr-branch-guide">
            <p className="sc-pr-guide-text">
              {isDetachedHead || !currentBranch
                ? t('git.pr.detachedHeadPrompt')
                : t('git.pr.onBaseBranch', { branch: currentBranch })}
            </p>
            <input
              type="text"
              className="sc-input"
              value={newBranchName}
              placeholder={t('git.pr.newBranchPlaceholder')}
              aria-label={t('git.pr.newBranchPlaceholder')}
              disabled={busy || submitting}
              onChange={(event) => setNewBranchName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void handleCreateWorkingBranch()
                }
              }}
            />
            <button
              type="button"
              className="sc-button-primary sc-commit-btn"
              disabled={busy || submitting || !newBranchName.trim()}
              onClick={() => void handleCreateWorkingBranch()}
            >
              {t('git.pr.createAndSwitchBranch')}
            </button>
          </div>
        ) : (
          <div className="sc-pr-form">
            <div className="sc-pr-flow">
              <span className="sc-pr-branch-pill" title={currentBranch}>
                <GitBranch size={12} aria-hidden="true" />
                <span>{currentBranch}</span>
              </span>
              <ArrowRight
                size={12}
                className="sc-pr-arrow"
                aria-hidden="true"
              />
              <select
                className="sc-branch-select sc-pr-base-select"
                aria-label={t('git.pr.baseBranch')}
                value={effectiveBase}
                disabled={busy || submitting || baseOptions.length === 0}
                onChange={(event) => setPrBase(event.target.value)}
              >
                {baseOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>

            <input
              type="text"
              className="sc-input"
              value={prTitle}
              placeholder={t('git.pr.titlePlaceholder')}
              aria-label={t('git.pr.titlePlaceholder')}
              disabled={busy || submitting}
              onChange={(event) => setPrTitle(event.target.value)}
            />

            <textarea
              className="sc-textarea"
              rows={3}
              value={prBody}
              placeholder={t('git.pr.bodyPlaceholder')}
              aria-label={t('git.pr.bodyPlaceholder')}
              disabled={busy || submitting}
              onChange={(event) => setPrBody(event.target.value)}
            />

            <label className="sc-pr-draft-check">
              <input
                type="checkbox"
                checked={prDraft}
                disabled={busy || submitting}
                onChange={(event) => setPrDraft(event.target.checked)}
              />
              <span>{t('git.pr.draft')}</span>
            </label>

            <button
              type="button"
              className="sc-button-primary sc-commit-btn sc-pr-submit-btn"
              disabled={
                busy || submitting || !prTitle.trim() || !effectiveBase
              }
              onClick={() => void handleCreatePr()}
            >
              <GitPullRequest size={13} aria-hidden="true" />
              <span>
                {submitting ? t('git.pr.creating') : t('git.pr.create')}
              </span>
            </button>
          </div>
        )}
      </div>

      <div className="sc-pr-list-section">
        <div className="sc-section-header">
          <span className="sc-section-title">{t('git.pr.openList')}</span>
          <span className="sc-section-count">{prList.pullRequests.length}</span>
        </div>

        <div className="sc-changes sc-pr-list">
          {prList.pullRequests.length === 0 ? (
            <div className="sc-empty-changes">{t('git.pr.empty')}</div>
          ) : (
            prList.pullRequests.map((pr) => {
              const isCurrent =
                !isDetachedHead && currentBranch === pr.headRef
              const isCheckingOut = checkingOutRef === pr.headRef
              return (
                <div key={pr.number} className="sc-pr-row">
                  <div className="sc-pr-title-line">
                    <span className="sc-pr-number">#{pr.number}</span>
                    {pr.draft && (
                      <span className="sc-pr-draft-badge">
                        {t('git.pr.draft')}
                      </span>
                    )}
                    <span className="sc-pr-title" title={pr.title}>
                      {pr.title}
                    </span>
                  </div>
                  <div className="sc-pr-meta">
                    <span
                      className="sc-pr-refs"
                      title={`${pr.headRef} → ${pr.baseRef}`}
                    >
                      {pr.headRef} → {pr.baseRef}
                    </span>
                    <span className="sc-pr-author" title={pr.updatedAt}>
                      @{pr.author}
                    </span>
                  </div>
                  <div className="sc-pr-actions">
                    <button
                      type="button"
                      className="sc-button-secondary sc-pr-action-btn"
                      disabled={
                        busy ||
                        submitting ||
                        checkingOutRef !== null ||
                        isCurrent
                      }
                      onClick={() => void handleCheckout(pr.headRef)}
                    >
                      <GitBranch size={12} aria-hidden="true" />
                      <span>
                        {isCheckingOut
                          ? t('git.pr.checkingOut')
                          : isCurrent
                            ? t('git.pr.checkedOut')
                            : t('git.pr.checkout')}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="sc-button-secondary sc-pr-action-btn"
                      onClick={() => onOpenUrl(pr.htmlUrl)}
                    >
                      <ExternalLink size={12} aria-hidden="true" />
                      <span>{t('git.pr.openInBrowser')}</span>
                    </button>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
