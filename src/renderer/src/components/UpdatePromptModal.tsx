import { useCallback, useEffect, useRef } from 'react'
import { Download, ExternalLink, X } from 'lucide-react'
import {
  downloadAndInstallUpdate,
  openReleaseDownloadPage
} from '../features/updater'
import { locale } from '../locales'
import { useSession } from '../stores/session'
import { IconButton } from './IconButton'

export function UpdatePromptModal({
  open,
  onClose
}: {
  open: boolean
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const updater = useSession((state) => state.updater)
  const t = locale.t.bind(locale)

  const busy =
    updater.status === 'downloading' || updater.status === 'installing'

  const handleClose = useCallback(() => {
    if (busy) return
    onClose()
  }, [busy, onClose])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  const progress =
    updater.totalBytes !== undefined && updater.totalBytes > 0
      ? Math.min(
          100,
          Math.round(((updater.downloadedBytes ?? 0) / updater.totalBytes) * 100)
        )
      : undefined

  return (
    <dialog
      ref={dialogRef}
      className="noir-dialog update-dialog"
      aria-labelledby="update-prompt-title"
      aria-describedby="update-prompt-desc"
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
        <h2 id="update-prompt-title">{t('updates.prompt.title')}</h2>
        <IconButton label={t('close')} disabled={busy} onClick={handleClose}>
          <X size={15} />
        </IconButton>
      </div>

      <p id="update-prompt-desc" className="update-dialog-message">
        {t('updates.available', { version: updater.availableVersion ?? '' })}
      </p>

      {!updater.autoUpdateSupported && (
        <p className="update-dialog-note">{t('updates.linuxDebNote')}</p>
      )}

      {updater.status === 'error' && updater.errorMessage && (
        <div className="update-dialog-error" role="alert">
          {updater.errorMessage}
        </div>
      )}

      {updater.status === 'downloading' && progress !== undefined && (
        <div className="settings-update-progress" aria-hidden="true">
          <div
            className="settings-update-progress-bar"
            style={{ width: `${progress}%` }}
          />
        </div>
      )}

      <div className="update-dialog-actions">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={handleClose}
        >
          {t('updates.prompt.later')}
        </button>
        {updater.autoUpdateSupported ? (
          <button
            type="button"
            className="button button-primary"
            disabled={busy}
            onClick={() => void downloadAndInstallUpdate()}
          >
            <Download size={14} />
            <span>
              {updater.status === 'installing'
                ? t('updates.installing')
                : updater.status === 'downloading'
                  ? progress !== undefined
                    ? t('updates.downloading', { progress })
                    : t('updates.downloadingUnknown')
                  : t('updates.prompt.updateNow')}
            </span>
          </button>
        ) : (
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              openReleaseDownloadPage()
              onClose()
            }}
          >
            <ExternalLink size={14} />
            <span>{t('updates.prompt.openDownloadPage')}</span>
          </button>
        )}
      </div>
    </dialog>
  )
}
