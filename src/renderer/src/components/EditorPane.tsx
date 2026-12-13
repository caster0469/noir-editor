import {
  AlignLeft,
  AlertTriangle,
  ChevronRight,
  Download,
  X
} from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  applyFormatDiff,
  cancelFormatDiff,
  clearFormatNotice,
  closeTab,
  execute,
  formatActiveTab,
  installPrettierAndFormat,
  reloadTab,
  run
} from '../features/actions'
import { within } from '../features/client'
import { computeSideBySideDiff } from '../features/diff'
import { activate, mountEditor } from '../features/editors'
import { countDiagnostics } from '../features/lsp'
import { locale } from '../locales'
import { useSession } from '../stores/session'
import { FileIcon } from './FileIcon'
import { IconButton } from './IconButton'
import { Minimap } from './Minimap'

export default function EditorPane() {
  const tabs = useSession((state) => state.tabs)
  const active = useSession((state) => state.active)
  const project = useSession((state) => state.project)
  const diagnostics = useSession((state) => state.diagnostics)
  const preferences = useSession((state) => state.settings.preferences)
  const formatDiff = useSession((state) => state.formatDiff)
  const formatNotice = useSession((state) => state.formatNotice)
  const [formatting, setFormatting] = useState(false)
  const [installingPrettier, setInstallingPrettier] = useState(false)
  const tab = tabs.find((current) => current.id === active)
  const t = locale.t.bind(locale)
  const relative =
    tab && project && within(project.path, tab.file.path)
      ? tab.file.path.slice(project.path.length).split(/[\\/]/).filter(Boolean)
      : undefined
  const breadcrumbs = tab
    ? relative && project
      ? [project.name, ...relative]
      : [tab.file.name]
    : []
  const activeDiff =
    formatDiff && tab && formatDiff.tabId === tab.id ? formatDiff : undefined

  const handleFormat = () => {
    if (formatting) return
    setFormatting(true)
    void run(async () => {
      try {
        await formatActiveTab()
      } finally {
        setFormatting(false)
      }
    })
  }

  const handleInstallPrettier = () => {
    if (installingPrettier) return
    setInstallingPrettier(true)
    void run(async () => {
      try {
        await installPrettierAndFormat()
      } finally {
        setInstallingPrettier(false)
      }
    })
  }

  return (
    <>
      <div className="tabs" aria-label={t('tabs')}>
        {tabs.map((entry) => {
          const counts = countDiagnostics(diagnostics[entry.file.path])
          return (
            <div
              className="editor-tab"
              key={entry.id}
              data-active={entry.id === active}
            >
              <button
                type="button"
                className="select-tab"
                aria-pressed={entry.id === active}
                title={entry.file.path}
                onClick={() => activate(entry.id)}
              >
                <FileIcon name={entry.file.name} size={15} />
                <span>{entry.file.name}</span>
                {entry.dirty && (
                  <i className="dirty-dot" aria-label={t('unsaved')} />
                )}
                {counts.errors > 0 ? (
                  <span
                    className="tab-diagnostic tab-diagnostic-count"
                    aria-hidden="true"
                  >
                    {counts.errors}
                  </span>
                ) : (
                  counts.warnings > 0 && (
                    <i
                      className="tab-diagnostic tab-diagnostic-dot"
                      aria-hidden="true"
                    />
                  )
                )}
              </button>
              <IconButton
                label={`${t('close')} ${entry.file.name}`}
                onClick={() => void run(() => closeTab(entry.id))}
              >
                <X size={13} />
              </IconButton>
            </div>
          )
        })}
      </div>
      <div className="breadcrumbs-bar">
        <nav className="breadcrumbs" aria-label={t('breadcrumbs')}>
          {breadcrumbs.map((crumb, index) => (
            <span key={index} title={crumb}>
              {index > 0 && <ChevronRight size={13} />}
              {crumb}
            </span>
          ))}
        </nav>
        {tab && (
          <button
            type="button"
            className="format-button"
            title={t('format.shortcut')}
            disabled={formatting}
            onClick={handleFormat}
          >
            <AlignLeft size={13} />
            <span>{t('format.action')}</span>
          </button>
        )}
      </div>
      {formatNotice && (
        <div
          role="status"
          className={`format-notice format-notice-${formatNotice.kind}`}
        >
          <span>{formatNotice.message}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {formatNotice.installTool === 'prettier' && (
              <button
                type="button"
                className="button button-primary"
                disabled={installingPrettier}
                onClick={handleInstallPrettier}
              >
                <Download size={12} />
                {installingPrettier
                  ? t('format.installingPrettier')
                  : t('format.installPrettier')}
              </button>
            )}
            <IconButton label={t('close')} onClick={clearFormatNotice}>
              <X size={13} />
            </IconButton>
          </div>
        </div>
      )}
      {tab?.status && (
        <div role="status" className="disk-notice">
          <AlertTriangle size={16} />
          <span>
            {t(
              tab.status === 'changed' || tab.status === 'conflict'
                ? 'changed'
                : tab.status === 'missing'
                  ? 'missing'
                  : `error.${tab.status}`
            )}
          </span>
          <button
            className="button"
            onClick={() => void run(() => reloadTab(tab.id, true))}
          >
            {t('reload')}
          </button>
          <button
            className="button"
            onClick={() => void run(() => execute('saveAs'))}
          >
            {t('saveAs')}
          </button>
        </div>
      )}
      {activeDiff && (
        <FormatDiffView
          name={activeDiff.name}
          before={activeDiff.before}
          after={activeDiff.after}
        />
      )}
      <div className="editor-workspace" hidden={Boolean(activeDiff)}>
        <EditorSurface />
        {(preferences.minimap ?? true) && tab && (
          <Minimap
            tabId={tab.id}
            diagnostics={diagnostics[tab.file.path]}
            theme={preferences.theme}
            tabSize={preferences.tabSize}
          />
        )}
      </div>
    </>
  )
}

function FormatDiffView({
  name,
  before,
  after
}: {
  name: string
  before: string
  after: string
}) {
  const t = locale.t.bind(locale)
  const rows = useMemo(
    () => computeSideBySideDiff(before, after),
    [before, after]
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancelFormatDiff()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  return (
    <section
      className="format-diff-view"
      aria-label={`${t('format.diffTitle')}: ${name}`}
    >
      <div className="format-diff-toolbar">
        <span className="format-diff-title">
          {t('format.diffTitle')} — {name}
        </span>
        <div className="format-diff-actions">
          <button
            type="button"
            className="button"
            onClick={() => cancelFormatDiff()}
          >
            {t('format.cancel')}
          </button>
          <button
            type="button"
            className="button button-primary"
            onClick={() => applyFormatDiff()}
          >
            {t('format.apply')}
          </button>
        </div>
      </div>
      <div className="format-diff-headers">
        <div className="format-diff-col-header">{t('format.before')}</div>
        <div className="format-diff-col-header">{t('format.after')}</div>
      </div>
      <div className="format-diff-scroll">
        {rows.map((row, index) => (
          <div className="format-diff-row" key={index}>
            <div className={`format-diff-cell format-diff-${row.leftType}`}>
              <span className="format-diff-ln">{row.leftLine ?? ''}</span>
              <code className="format-diff-code">{row.leftText || ' '}</code>
            </div>
            <div className={`format-diff-cell format-diff-${row.rightType}`}>
              <span className="format-diff-ln">{row.rightLine ?? ''}</span>
              <code className="format-diff-code">{row.rightText || ' '}</code>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

function EditorSurface() {
  const ref = useRef<HTMLDivElement>(null)
  const label = locale.t('editor')
  useLayoutEffect(() => {
    const node = ref.current
    return node ? mountEditor(node, locale.t('editor')) : undefined
  }, [])
  useLayoutEffect(() => {
    ref.current?.querySelector('.cm-content')?.setAttribute('aria-label', label)
  }, [label])
  return <div className="editor-surface" ref={ref} />
}
