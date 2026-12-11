import { AlertTriangle, ChevronRight, X } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { closeTab, execute, reloadTab, run } from '../features/actions'
import { within } from '../features/client'
import { activate, mountEditor } from '../features/editors'
import { locale } from '../locales'
import { useSession } from '../stores/session'
import { FileIcon } from './FileIcon'
import { IconButton } from './IconButton'

export default function EditorPane() {
  const tabs = useSession((state) => state.tabs)
  const active = useSession((state) => state.active)
  const project = useSession((state) => state.project)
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
  return (
    <>
      <div className="tabs" aria-label={t('tabs')}>
        {tabs.map((entry) => (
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
            </button>
            <IconButton
              label={`${t('close')} ${entry.file.name}`}
              onClick={() => void run(() => closeTab(entry.id))}
            >
              <X size={13} />
            </IconButton>
          </div>
        ))}
      </div>
      <nav className="breadcrumbs" aria-label={t('breadcrumbs')}>
        {breadcrumbs.map((crumb, index) => (
          <span key={index} title={crumb}>
            {index > 0 && <ChevronRight size={13} />}
            {crumb}
          </span>
        ))}
      </nav>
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
      <EditorSurface />
    </>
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
