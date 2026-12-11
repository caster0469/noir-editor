import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Check,
  Copy,
  ExternalLink,
  LogIn,
  LogOut,
  User,
  X
} from 'lucide-react'
import type {
  GitHubAuthError,
  GitHubDeviceFlowStart,
  GitHubUser
} from '../../../shared/ipc'
import { locale } from '../locales'
import {
  githubAuthStatus,
  githubCancelDeviceFlow,
  githubLogout,
  githubOpenVerification,
  githubPollDeviceFlow,
  githubStartDeviceFlow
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

export function GitHubModal({
  open,
  user,
  onUserChange,
  onClose
}: {
  open: boolean
  user: GitHubUser | null
  onUserChange: (user: GitHubUser | null) => void
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [checking, setChecking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [flow, setFlow] = useState<GitHubDeviceFlowStart | null>(null)
  const [copied, setCopied] = useState(false)
  const [justConnected, setJustConnected] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const t = locale.t.bind(locale)

  const handleClose = useCallback(() => {
    if (flow) {
      void githubCancelDeviceFlow()
      setFlow(null)
    }
    setError(null)
    setCopied(false)
    setJustConnected(false)
    onClose()
  }, [flow, onClose])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    let active = true
    const loadStatus = async () => {
      setChecking(true)
      setError(null)
      const result = await githubAuthStatus()
      if (!active) return
      setChecking(false)
      if (result.ok) {
        onUserChange(result.value.user)
      } else {
        setError(formatGitHubError(result.error))
      }
    }
    void loadStatus()
    return () => {
      active = false
    }
  }, [open, onUserChange])

  useEffect(() => {
    if (!open || !flow) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let delayMs = Math.max(flow.interval, 1) * 1000

    const poll = async () => {
      const result = await githubPollDeviceFlow()
      if (!active) return
      if (!result.ok) {
        setFlow(null)
        setError(formatGitHubError(result.error))
        return
      }
      const outcome = result.value
      switch (outcome.status) {
        case 'pending':
          timer = setTimeout(() => void poll(), delayMs)
          break
        case 'slowDown':
          delayMs = Math.max(outcome.interval, 5) * 1000
          timer = setTimeout(() => void poll(), delayMs)
          break
        case 'authorized':
          setFlow(null)
          setJustConnected(true)
          setError(null)
          onUserChange(outcome.user)
          break
        case 'expired':
          setFlow(null)
          setError(locale.t('github.errors.expired'))
          break
        case 'denied':
          setFlow(null)
          setError(locale.t('github.errors.denied'))
          break
      }
    }

    timer = setTimeout(() => void poll(), delayMs)
    return () => {
      active = false
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [open, flow, onUserChange])

  const startLogin = async () => {
    setBusy(true)
    setError(null)
    setJustConnected(false)
    setCopied(false)
    const result = await githubStartDeviceFlow()
    setBusy(false)
    if (result.ok) {
      setFlow(result.value)
    } else {
      setError(formatGitHubError(result.error))
    }
  }

  const copyUserCode = async () => {
    if (!flow) return
    try {
      await navigator.clipboard.writeText(flow.userCode)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setError(t('github.errors.clipboard'))
    }
  }

  const openVerification = async () => {
    if (!flow) return
    const result = await githubOpenVerification(flow.verificationUri)
    if (!result.ok) {
      setError(formatGitHubError(result.error))
    }
  }

  const cancelLogin = () => {
    void githubCancelDeviceFlow()
    setFlow(null)
    setCopied(false)
  }

  const signOut = async () => {
    setBusy(true)
    setError(null)
    setJustConnected(false)
    const result = await githubLogout()
    setBusy(false)
    if (result.ok) {
      onUserChange(null)
    } else {
      setError(formatGitHubError(result.error))
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="noir-dialog github-dialog"
      aria-labelledby="github-dialog-title"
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
        <h2 id="github-dialog-title">{t('github.title')}</h2>
        <IconButton label={t('close')} onClick={handleClose}>
          <X size={15} />
        </IconButton>
      </div>

      {error && (
        <div className="github-error" role="alert">
          {error}
        </div>
      )}

      {checking && !flow ? (
        <p className="github-muted">{t('github.loading')}</p>
      ) : user ? (
        <div className="github-account-card">
          {justConnected && (
            <div className="github-success" role="status">
              <Check size={14} />
              <span>{t('github.connected')}</span>
            </div>
          )}
          <div className="github-profile">
            {user.avatarUrl ? (
              <img
                className="github-avatar"
                src={user.avatarUrl}
                alt={user.login}
                width={40}
                height={40}
              />
            ) : (
              <div className="github-avatar-fallback" aria-hidden="true">
                <User size={18} />
              </div>
            )}
            <div className="github-profile-meta">
              {user.name && <div className="github-name">{user.name}</div>}
              <div className="github-login">
                {t('github.signedInAs', { login: user.login })}
              </div>
            </div>
          </div>
          <div className="github-actions">
            <button
              type="button"
              className="github-button-secondary"
              disabled={busy}
              onClick={() => void signOut()}
            >
              <LogOut size={14} />
              <span>{t('github.signOut')}</span>
            </button>
          </div>
        </div>
      ) : flow ? (
        <div className="github-device-flow">
          <div className="github-code-label">{t('github.userCode')}</div>
          <div className="github-code-row">
            <code className="github-user-code">{flow.userCode}</code>
            <button
              type="button"
              className="github-button-secondary"
              onClick={() => void copyUserCode()}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
              <span>{t(copied ? 'github.copied' : 'github.copyCode')}</span>
            </button>
          </div>
          <button
            type="button"
            className="github-button-primary"
            onClick={() => void openVerification()}
          >
            <ExternalLink size={14} />
            <span>{t('github.openBrowser')}</span>
          </button>
          <p className="github-muted">{t('github.waiting')}</p>
          <div className="github-actions">
            <button
              type="button"
              className="github-button-secondary"
              onClick={cancelLogin}
            >
              {t('github.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className="github-signed-out">
          <p className="github-muted">{t('github.description')}</p>
          <button
            type="button"
            className="github-button-primary"
            disabled={busy}
            onClick={() => void startLogin()}
          >
            <LogIn size={14} />
            <span>{t('github.signIn')}</span>
          </button>
        </div>
      )}
    </dialog>
  )
}
