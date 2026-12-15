import {
  AlertTriangle,
  ArrowUpCircle,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleX,
  Folder
} from 'lucide-react'
import { useMemo } from 'react'
import type { Tab } from '../stores/tabs'
import { run, updateSettings } from '../features/actions'
import { languageOf } from '../features/languages'
import { locale } from '../locales'
import {
  openSettingsToUpdates,
  toggleProblems,
  useSession
} from '../stores/session'

export function StatusBar() {
  const project = useSession((state) => state.project)
  const tab = useSession((state) =>
    state.tabs.find((tab) => tab.id === state.active)
  )
  const diagnostics = useSession((state) => state.diagnostics)
  const problemsVisible = useSession((state) => state.problemsVisible)
  const updater = useSession((state) => state.updater)
  const { line, column } = useSession((state) => state.cursor)
  const { tabSize, wrap } = useSession((state) => state.settings.preferences)
  const t = locale.t.bind(locale)
  const counts = useMemo(() => {
    let errors = 0
    let warnings = 0
    for (const list of Object.values(diagnostics)) {
      for (const item of list) {
        if (item.severity === 'error') errors++
        else if (item.severity === 'warning') warnings++
      }
    }
    return { errors, warnings }
  }, [diagnostics])
  const eol = useMemo(() => displayedEnding(tab), [tab])
  const label =
    eol === 'none'
      ? t('noLineEnding')
      : eol === 'mixed'
        ? t('mixed')
        : eol?.toUpperCase()
  const hasUpdate =
    (updater.status === 'available' ||
      updater.status === 'downloading' ||
      updater.status === 'installing') &&
    Boolean(updater.availableVersion)
  return (
    <footer className="statusbar">
      <div className="status-left">
        {project && (
          <span className="status-project" title={project.path}>
            <Folder size={13} />
            {project.name}
          </span>
        )}
        <button
          type="button"
          className="status-problems"
          aria-pressed={problemsVisible}
          title={t('problems.title')}
          onClick={toggleProblems}
        >
          <CircleX size={12} />
          <span>{counts.errors}</span>
          <AlertTriangle size={12} />
          <span>{counts.warnings}</span>
        </button>
        {hasUpdate && (
          <button
            type="button"
            className="status-update"
            title={t('updates.badgeTitle', {
              version: updater.availableVersion ?? ''
            })}
            onClick={openSettingsToUpdates}
          >
            <ArrowUpCircle size={12} />
            <span>
              {t('updates.badge', { version: updater.availableVersion ?? '' })}
            </span>
          </button>
        )}
        {tab && (
          <span className={tab.status ? 'status-warning' : ''}>
            {tab.status ? (
              <CircleAlert size={13} />
            ) : tab.dirty ? (
              <Circle size={11} />
            ) : (
              <CircleCheck size={13} />
            )}
            {t(tab.dirty ? 'unsaved' : 'saved')}
          </span>
        )}
      </div>
      {tab && (
        <div className="status-right">
          <span>{t('location', { line, column })}</span>
          <span>{t('spaces', { size: tabSize })}</span>
          <span>
            {tab.file.encoding === 'utf8-bom' ? 'UTF-8 BOM' : 'UTF-8'}
          </span>
          <span>{label}</span>
          <button
            aria-pressed={wrap}
            onClick={() => void run(() => updateSettings({ wrap: !wrap }))}
          >
            {t('wrap')}
          </button>
          <span>{languageOf(tab.file.name) ?? t('plainText')}</span>
        </div>
      )}
    </footer>
  )
}

function displayedEnding(tab: Tab | undefined) {
  if (!tab || !tab.dirty) return tab?.file.eol
  if (tab.lineCount === 1) return 'none'
  if (tab.eol === 'none') return 'lf'
  if (tab.eol !== 'mixed') return tab.eol
  const first = tab.endings?.[0] ?? 'lf'
  return tab.endings?.some((ending) => ending !== first) ? 'mixed' : first
}
