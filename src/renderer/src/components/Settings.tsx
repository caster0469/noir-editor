import {
  Bug,
  Download,
  ExternalLink,
  Lightbulb,
  RefreshCw,
  Trash2,
  X
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { version as appVersion } from '../../../../package.json'
import type {
  LspServerInfo,
  ManagedServerId,
  PrettierStatus
} from '../../../shared/ipc'
import type { Preferences } from '../../../shared/settings'
import { run, updateSettings } from '../features/actions'
import { reopenLspTabsForLanguages } from '../features/lsp'
import {
  checkForUpdates,
  downloadAndInstallUpdate,
  openReleaseDownloadPage
} from '../features/updater'
import { locale } from '../locales'
import {
  getPrettierStatus,
  githubOpenPullRequestUrl,
  installPrettier,
  lspInstallServer,
  lspListServers,
  lspUninstallServer
} from '../services/platform'
import { setSession, useSession } from '../stores/session'
import { IconButton } from './IconButton'

function getOsName(): string {
  const platform = navigator.platform || navigator.userAgent
  if (/Mac|iPhone|iPad|iPod/i.test(platform)) return 'macOS'
  if (/Win/i.test(platform)) return 'Windows'
  if (/Linux/i.test(platform)) return 'Linux'
  return 'Unknown'
}

export function Settings({
  open,
  preferences,
  onClose
}: {
  open: boolean
  preferences: Preferences
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [current, setCurrent] = useState(preferences)
  const [saved, setSaved] = useState(false)
  const [servers, setServers] = useState<LspServerInfo[]>([])
  const [busyServer, setBusyServer] = useState<{
    id: ManagedServerId
    action: 'install' | 'uninstall'
  } | null>(null)
  const [serverFeedback, setServerFeedback] = useState<string | null>(null)
  const [prettierStatus, setPrettierStatus] = useState<PrettierStatus | null>(
    null
  )
  const [installingPrettier, setInstallingPrettier] = useState(false)
  const [prettierFeedback, setPrettierFeedback] = useState<string | null>(null)
  const updateSectionRef = useRef<HTMLElement>(null)
  const updater = useSession((state) => state.updater)
  const settingsSection = useSession((state) => state.settingsSection)
  const t = locale.t.bind(locale)

  const refreshServers = useCallback(async () => {
    const result = await lspListServers()
    if (result.ok) {
      setServers(result.value)
    }
  }, [])

  const refreshPrettier = useCallback(async () => {
    const result = await getPrettierStatus()
    if (result.ok) {
      setPrettierStatus(result.value)
    }
  }, [])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      setCurrent(preferences)
      setSaved(false)
      setServerFeedback(null)
      setPrettierFeedback(null)
      dialog.showModal()
      void refreshServers()
      void refreshPrettier()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open, preferences, refreshServers, refreshPrettier])

  useEffect(() => {
    if (!open || settingsSection !== 'updates') return
    updateSectionRef.current?.scrollIntoView({ block: 'nearest' })
    setSession({ settingsSection: undefined })
  }, [open, settingsSection])

  const handleInstallPrettier = async () => {
    setInstallingPrettier(true)
    setPrettierFeedback(null)
    try {
      const result = await installPrettier()
      if (!result.ok) {
        setPrettierFeedback(t(`error.${result.error}`))
        return
      }
      setPrettierStatus(result.value.status)
      if (result.value.outcome === 'npmNotFound') {
        setPrettierFeedback(t('format.npmNotFound'))
      } else if (result.value.outcome === 'failed') {
        setPrettierFeedback(result.value.message)
      }
    } finally {
      setInstallingPrettier(false)
    }
  }

  const handleInstall = async (id: ManagedServerId) => {
    setBusyServer({ id, action: 'install' })
    setServerFeedback(null)
    try {
      const result = await lspInstallServer(id)
      if (!result.ok) {
        setServerFeedback(t(`error.${result.error}`))
        return
      }
      const value = result.value
      if (value.outcome === 'installed') {
        await reopenLspTabsForLanguages(value.server.languages)
      } else if (value.outcome === 'manual') {
        setServerFeedback(
          value.command
            ? t('problems.manualInstall', { command: value.command })
            : `${t('problems.manualInstallGuide')} (${value.url})`
        )
      } else {
        setServerFeedback(value.message)
      }
      await refreshServers()
    } finally {
      setBusyServer(null)
    }
  }

  const handleUninstall = async (id: ManagedServerId) => {
    setBusyServer({ id, action: 'uninstall' })
    setServerFeedback(null)
    try {
      const result = await lspUninstallServer(id)
      if (!result.ok) {
        setServerFeedback(t(`error.${result.error}`))
      }
      await refreshServers()
    } finally {
      setBusyServer(null)
    }
  }

  const patch = (properties: Partial<Preferences>) => {
    setCurrent((previous) => ({ ...previous, ...properties }))
    setSaved(false)
  }
  const toggles = [
    'fontLigatures',
    'wrap',
    'lineNumbers',
    'minimap',
    'showDotfiles',
    'formatOnSave',
    'autoSave',
    'restoreSession'
  ] as const
  return (
    <dialog
      ref={dialogRef}
      className="noir-dialog settings-dialog"
      aria-labelledby="settings-dialog-title"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) {
          onClose()
        }
      }}
    >
      <div className="noir-dialog-header">
        <h2 id="settings-dialog-title">{t('settings')}</h2>
        <IconButton label={t('close')} onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const changes = Object.fromEntries(
            Object.entries(current).filter(
              ([key, value]) => preferences[key as keyof Preferences] !== value
            )
          )
          void run(async () => {
            await updateSettings(changes)
            setSaved(true)
          })
        }}
      >
        <div className="settings-grid">
          <label>
            {t('theme')}
            <select
              value={current.theme}
              onChange={(event) =>
                patch({
                  theme: event.target.value === 'light' ? 'light' : 'dark'
                })
              }
            >
              <option value="dark">{t('dark')}</option>
              <option value="light">{t('light')}</option>
            </select>
          </label>
          <label>
            {t('language')}
            <select
              value={current.locale}
              onChange={(event) =>
                patch({ locale: event.target.value === 'ja' ? 'ja' : 'en' })
              }
            >
              <option value="en">English</option>
              <option value="ja">日本語</option>
            </select>
          </label>
          <label className="full">
            {t('font')}
            <input
              required
              maxLength={80}
              value={current.fontFamily}
              onChange={(event) => patch({ fontFamily: event.target.value })}
            />
          </label>
          <label>
            {t('fontSize')}
            <input
              required
              type="number"
              min={10}
              max={32}
              value={current.fontSize}
              onChange={(event) =>
                patch({ fontSize: event.target.valueAsNumber })
              }
            />
          </label>
          <label>
            {t('lineHeight')}
            <input
              required
              type="number"
              min={1.2}
              max={2.4}
              step="any"
              value={Number.isNaN(current.lineHeight) ? '' : current.lineHeight}
              onChange={(event) =>
                patch({ lineHeight: event.target.valueAsNumber })
              }
            />
          </label>
          <label>
            {t('tabSize')}
            <input
              required
              type="number"
              min={1}
              max={8}
              value={current.tabSize}
              onChange={(event) =>
                patch({ tabSize: event.target.valueAsNumber })
              }
            />
          </label>
          {toggles.map((key) => (
            <label className="full checkbox" key={key}>
              <input
                type="checkbox"
                checked={
                  key === 'minimap' || key === 'restoreSession'
                    ? (current[key] ?? true)
                    : current[key]
                }
                onChange={(event) => patch({ [key]: event.target.checked })}
              />
              {t(key === 'showDotfiles' ? 'dotfiles' : key)}
            </label>
          ))}
        </div>
        <div className="form-actions">
          {saved && <span role="status">{t('settingsSaved')}</span>}
          <button type="button" className="button" onClick={onClose}>
            {t('close')}
          </button>
          <button type="submit" className="button button-primary">
            {t('apply')}
          </button>
        </div>
      </form>
      <section
        className="settings-section"
        aria-labelledby="formatter-settings-title"
      >
        <div className="settings-section-header">
          <div>
            <h3 id="formatter-settings-title">{t('format.settingsTitle')}</h3>
            <p className="settings-section-desc">
              {t('format.settingsDescription')}
            </p>
          </div>
          <IconButton
            label={t('lsp.refresh')}
            onClick={() => void refreshPrettier()}
          >
            <RefreshCw size={14} />
          </IconButton>
        </div>
        {prettierFeedback && (
          <div className="lsp-server-feedback" role="status">
            {prettierFeedback}
          </div>
        )}
        <ul className="lsp-server-list">
          <li className="lsp-server-row">
            <div className="lsp-server-info">
              <span className="lsp-server-name">Prettier</span>
              {prettierStatus && (
                <span
                  className={`lsp-server-badge is-${
                    prettierStatus.source === 'workspace'
                      ? 'system'
                      : prettierStatus.source
                  }`}
                >
                  {prettierStatus.source === 'workspace'
                    ? t('format.status.workspace')
                    : t(`lsp.status.${prettierStatus.source}`)}
                </span>
              )}
            </div>
            <div className="lsp-server-actions">
              {prettierStatus?.source === 'not_installed' &&
                prettierStatus.canInstall && (
                  <button
                    type="button"
                    className="button"
                    disabled={installingPrettier}
                    onClick={() => void handleInstallPrettier()}
                  >
                    <Download size={12} />
                    {installingPrettier
                      ? t('format.installingPrettier')
                      : t('format.installPrettier')}
                  </button>
                )}
            </div>
          </li>
        </ul>
      </section>
      <section className="settings-section" aria-labelledby="lsp-settings-title">
        <div className="settings-section-header">
          <div>
            <h3 id="lsp-settings-title">{t('lsp.title')}</h3>
            <p className="settings-section-desc">{t('lsp.description')}</p>
          </div>
          <IconButton
            label={t('lsp.refresh')}
            onClick={() => void refreshServers()}
          >
            <RefreshCw size={14} />
          </IconButton>
        </div>
        {serverFeedback && (
          <div className="lsp-server-feedback" role="status">
            {serverFeedback}
          </div>
        )}
        <ul className="lsp-server-list">
          {servers.map((server) => {
            const isInstalling =
              busyServer?.id === server.id && busyServer.action === 'install'
            const isUninstalling =
              busyServer?.id === server.id && busyServer.action === 'uninstall'
            return (
              <li key={server.id} className="lsp-server-row">
                <div className="lsp-server-info">
                  <span className="lsp-server-name">
                    {t(`lsp.servers.${server.id}`)}
                  </span>
                  <span className={`lsp-server-badge is-${server.source}`}>
                    {t(`lsp.status.${server.source}`)}
                  </span>
                </div>
                <div className="lsp-server-actions">
                  {server.source === 'not_installed' &&
                    server.autoInstallable && (
                      <button
                        type="button"
                        className="button"
                        disabled={busyServer !== null}
                        onClick={() => void handleInstall(server.id)}
                      >
                        <Download size={12} />
                        {isInstalling
                          ? t('lsp.installing')
                          : t('lsp.install')}
                      </button>
                    )}
                  {server.source === 'not_installed' &&
                    !server.autoInstallable && (
                      <button
                        type="button"
                        className="button"
                        onClick={() =>
                          setServerFeedback(
                            server.guideCommand
                              ? t('problems.manualInstall', {
                                  command: server.guideCommand
                                })
                              : `${t('problems.manualInstallGuide')} (${server.guideUrl})`
                          )
                        }
                      >
                        {t('lsp.guide')}
                      </button>
                    )}
                  {server.canUninstall && (
                    <button
                      type="button"
                      className="button"
                      disabled={busyServer !== null}
                      onClick={() => void handleUninstall(server.id)}
                    >
                      <Trash2 size={12} />
                      {isUninstalling
                        ? t('lsp.uninstalling')
                        : t('lsp.uninstall')}
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      </section>
      <section
        ref={updateSectionRef}
        className="settings-section"
        aria-labelledby="update-settings-title"
      >
        <div className="settings-section-header">
          <div>
            <h3 id="update-settings-title">{t('updates.title')}</h3>
            <p className="settings-section-desc">
              {t('updates.currentVersion', { version: appVersion })}
            </p>
          </div>
          <button
            type="button"
            className="button"
            disabled={
              updater.status === 'checking' ||
              updater.status === 'downloading' ||
              updater.status === 'installing'
            }
            onClick={() => void checkForUpdates({ silent: false })}
          >
            <RefreshCw size={12} />
            {updater.status === 'checking'
              ? t('updates.checking')
              : t('updates.check')}
          </button>
        </div>
        {updater.status === 'upToDate' && (
          <p className="settings-update-status" role="status">
            {t('updates.upToDate')}
          </p>
        )}
        {updater.status === 'error' && updater.errorMessage && (
          <div className="lsp-server-feedback" role="status">
            {updater.errorMessage}
          </div>
        )}
        {(updater.status === 'available' ||
          updater.status === 'downloading' ||
          updater.status === 'installing') && (
          <div>
            <div className="settings-update-row">
              <span className="settings-update-status" role="status">
                {t('updates.available', {
                  version: updater.availableVersion ?? ''
                })}
              </span>
              <div className="settings-update-actions">
                {updater.autoUpdateSupported ? (
                  <button
                    type="button"
                    className="button button-primary"
                    disabled={
                      updater.status === 'downloading' ||
                      updater.status === 'installing'
                    }
                    onClick={() => void downloadAndInstallUpdate()}
                  >
                    <Download size={12} />
                    {updater.status === 'installing'
                      ? t('updates.installing')
                      : updater.status === 'downloading'
                        ? updater.totalBytes && updater.totalBytes > 0
                          ? t('updates.downloading', {
                              progress: Math.min(
                                100,
                                Math.round(
                                  ((updater.downloadedBytes ?? 0) /
                                    updater.totalBytes) *
                                    100
                                )
                              )
                            })
                          : t('updates.downloadingUnknown')
                        : t('updates.downloadAndRestart')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="button button-primary"
                    onClick={openReleaseDownloadPage}
                  >
                    <ExternalLink size={12} />
                    {t('updates.downloadLatest')}
                  </button>
                )}
              </div>
            </div>
            {!updater.autoUpdateSupported && (
              <p className="settings-section-desc">{t('updates.linuxDebNote')}</p>
            )}
            {updater.status === 'downloading' &&
              updater.totalBytes !== undefined &&
              updater.totalBytes > 0 && (
                <div className="settings-update-progress" aria-hidden="true">
                  <div
                    className="settings-update-progress-bar"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          ((updater.downloadedBytes ?? 0) /
                            updater.totalBytes) *
                            100
                        )
                      )}%`
                    }}
                  />
                </div>
              )}
          </div>
        )}
      </section>
      <section
        className="settings-section"
        aria-labelledby="feedback-settings-title"
      >
        <div className="settings-section-header">
          <h3 id="feedback-settings-title">{t('feedback.title')}</h3>
        </div>
        <div className="settings-feedback-grid">
          <button
            type="button"
            className="button settings-feedback-button"
            onClick={() => {
              const params = new URLSearchParams({
                template: 'bug_report.yml',
                version: appVersion,
                os: getOsName()
              })
              void githubOpenPullRequestUrl(
                `https://github.com/caster0469/noir-editor/issues/new?${params.toString()}`
              )
            }}
          >
            <Bug size={13} />
            {t('feedback.reportBug')}
          </button>
          <button
            type="button"
            className="button settings-feedback-button"
            onClick={() =>
              void githubOpenPullRequestUrl(
                'https://github.com/caster0469/noir-editor/issues/new?template=feature_request.yml'
              )
            }
          >
            <Lightbulb size={13} />
            {t('feedback.requestFeature')}
          </button>
        </div>
      </section>
    </dialog>
  )
}
