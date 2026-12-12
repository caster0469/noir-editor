import { AlertTriangle, CircleX, Download, Info } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  LspDiagnostic,
  LspServerInfo,
  ManagedServerId
} from '../../../shared/ipc'
import { openPathAt, run } from '../features/actions'
import { within } from '../features/client'
import {
  lspLanguageForPath,
  managedServerForLanguage,
  reopenLspTabsForLanguages
} from '../features/lsp'
import { locale } from '../locales'
import { lspInstallServer, lspListServers } from '../services/platform'
import { useSession } from '../stores/session'

type ProblemEntry = {
  path: string
  label: string
  diagnostic: LspDiagnostic
}

export default function ProblemsPanel() {
  const diagnostics = useSession((state) => state.diagnostics)
  const project = useSession((state) => state.project)
  const tabs = useSession((state) => state.tabs)
  const active = useSession((state) => state.active)
  const lspStatus = useSession((state) => state.lspStatus)
  const [servers, setServers] = useState<LspServerInfo[]>([])
  const [installing, setInstalling] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const t = locale.t.bind(locale)

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === active) ?? null,
    [tabs, active]
  )
  const activeTarget = activeTab
    ? lspLanguageForPath(activeTab.file.path)
    : null
  const missingLanguage =
    activeTarget && lspStatus[activeTarget.language]?.state === 'notInstalled'
      ? activeTarget.language
      : null
  const missingServerId = missingLanguage
    ? managedServerForLanguage(missingLanguage)
    : null

  const refreshServers = useCallback(async () => {
    const result = await lspListServers()
    if (result.ok) {
      setServers(result.value)
    }
  }, [])

  useEffect(() => {
    if (missingServerId) {
      setFeedback(null)
      void refreshServers()
    }
  }, [missingServerId, refreshServers])

  const missingServer = useMemo(
    () => servers.find((entry) => entry.id === missingServerId) ?? null,
    [servers, missingServerId]
  )
  const webBundlePending = useMemo(() => {
    if (missingServerId !== 'typescript' && missingServerId !== 'web') {
      return false
    }
    const ts = servers.find((entry) => entry.id === 'typescript')
    const web = servers.find((entry) => entry.id === 'web')
    return (
      ts?.source === 'not_installed' &&
      web?.source === 'not_installed' &&
      ts.autoInstallable &&
      web.autoInstallable
    )
  }, [missingServerId, servers])

  const handleInstall = async (ids: ManagedServerId[], key: string) => {
    setInstalling(key)
    setFeedback(null)
    try {
      for (const id of ids) {
        const result = await lspInstallServer(id)
        if (!result.ok) {
          setFeedback(t(`error.${result.error}`))
          break
        }
        const value = result.value
        if (value.outcome === 'installed') {
          await reopenLspTabsForLanguages(value.server.languages)
        } else if (value.outcome === 'manual') {
          setFeedback(
            value.command
              ? t('problems.manualInstall', { command: value.command })
              : `${t('problems.manualInstallGuide')} (${value.url})`
          )
        } else {
          setFeedback(value.message)
        }
      }
      await refreshServers()
    } finally {
      setInstalling(null)
    }
  }

  const items = useMemo<ProblemEntry[]>(() => {
    const entries: ProblemEntry[] = []
    for (const [path, list] of Object.entries(diagnostics)) {
      if (!list.length) continue
      const label =
        project && within(project.path, path)
          ? path.slice(project.path.length).replace(/^[\\/]/, '')
          : (path.split(/[\\/]/).at(-1) ?? path)
      const sorted = [...list].sort(
        (a, b) =>
          a.range.start.line - b.range.start.line ||
          a.range.start.character - b.range.start.character
      )
      for (const diagnostic of sorted) {
        entries.push({ path, label, diagnostic })
      }
    }
    entries.sort((a, b) => a.label.localeCompare(b.label))
    return entries
  }, [diagnostics, project])

  return (
    <section
      className="problems-panel"
      aria-label={t('problems.title')}
    >
      {missingServerId && (
        <div className="problems-notice" role="status">
          <Info size={14} />
          <span className="problems-notice-text">
            {t('problems.serverNotInstalled', {
              server: t(`lsp.servers.${missingServerId}`)
            })}
          </span>
          <div className="problems-notice-actions">
            {(!missingServer || missingServer.autoInstallable) && (
              <button
                type="button"
                className="button button-primary problems-install-btn"
                disabled={installing !== null}
                onClick={() =>
                  void handleInstall([missingServerId], missingServerId)
                }
              >
                <Download size={12} />
                {installing === missingServerId
                  ? t('problems.installing')
                  : t('problems.installServer')}
              </button>
            )}
            {webBundlePending && (
              <button
                type="button"
                className="button problems-install-btn"
                disabled={installing !== null}
                onClick={() =>
                  void handleInstall(['typescript', 'web'], 'web-bundle')
                }
              >
                {installing === 'web-bundle'
                  ? t('problems.installing')
                  : t('problems.installWebBundle')}
              </button>
            )}
            {missingServer && !missingServer.autoInstallable && (
              <button
                type="button"
                className="button problems-install-btn"
                onClick={() =>
                  setFeedback(
                    missingServer.guideCommand
                      ? t('problems.manualInstall', {
                          command: missingServer.guideCommand
                        })
                      : `${t('problems.manualInstallGuide')} (${missingServer.guideUrl})`
                  )
                }
              >
                {t('lsp.guide')}
              </button>
            )}
          </div>
        </div>
      )}
      {feedback && (
        <div className="problems-feedback" role="status">
          {feedback}
        </div>
      )}
      {items.length === 0 ? (
        <div className="problems-empty">{t('problems.empty')}</div>
      ) : (
        <ul className="problems-list">
          {items.map((item, index) => {
            const line = item.diagnostic.range.start.line + 1
            const column = item.diagnostic.range.start.character + 1
            const severity = item.diagnostic.severity
            return (
              <li key={`${item.path}:${line}:${column}:${index}`}>
                <button
                  type="button"
                  className={`problem-item is-${severity}`}
                  onClick={() =>
                    void run(() => openPathAt(item.path, line, column))
                  }
                >
                  <span className="problem-icon" aria-hidden="true">
                    {severity === 'error' ? (
                      <CircleX size={14} />
                    ) : severity === 'warning' ? (
                      <AlertTriangle size={14} />
                    ) : (
                      <Info size={14} />
                    )}
                  </span>
                  <span className="problem-message">
                    {item.diagnostic.message}
                  </span>
                  {item.diagnostic.source && (
                    <span className="problem-source">
                      {item.diagnostic.source}
                      {item.diagnostic.code
                        ? `(${item.diagnostic.code})`
                        : ''}
                    </span>
                  )}
                  <span className="problem-location">
                    {item.label} [{line}, {column}]
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
