import {
  ArrowUpRight,
  Braces,
  Download,
  FileText,
  Folder,
  SquarePlus
} from 'lucide-react'
import type { Command, Project } from '../../../shared/ipc'
import { execute, openRecent, run } from '../features/actions'
import { locale } from '../locales'

const beforeCloneActions = [
  { key: 'openFile', icon: FileText, shift: false, keyLabel: 'O' },
  { key: 'openFolder', icon: Folder, shift: true, keyLabel: 'O' }
] as const satisfies readonly {
  key: Command
  icon: typeof Folder
  shift: boolean
  keyLabel: string
}[]

const afterCloneActions = [
  { key: 'newWindow', icon: SquarePlus, shift: true, keyLabel: 'N' }
] as const satisfies readonly {
  key: Command
  icon: typeof Folder
  shift: boolean
  keyLabel: string
}[]

export const isMac = /Mac/.test(navigator.userAgent)

function formatShortcut(keyLabel: string, shift: boolean): string {
  if (isMac) {
    return shift ? `⌘ ⇧ ${keyLabel}` : `⌘ ${keyLabel}`
  }
  return shift ? `Ctrl+Shift+${keyLabel}` : `Ctrl+${keyLabel}`
}

export function Welcome({
  recent,
  onCloneRepo
}: {
  recent: Project[]
  onCloneRepo: () => void
}) {
  const t = locale.t.bind(locale)
  return (
    <div className="welcome-shell">
      <div className="welcome">
        <div className="welcome-logo" aria-hidden="true">
          <Braces size={29} strokeWidth={1.4} />
        </div>
        <h1>
          NoirCodeEditor<span aria-hidden="true">.</span>
        </h1>
        <p className="tagline">{t('tagline')}</p>
        <div className="welcome-actions">
          {beforeCloneActions.map(({ key, icon: Icon, shift, keyLabel }) => (
            <button key={key} onClick={() => void run(() => execute(key))}>
              <Icon size={16} />
              <span>{t(key)}</span>
              <kbd>{formatShortcut(keyLabel, shift)}</kbd>
            </button>
          ))}
          <button type="button" onClick={onCloneRepo}>
            <Download size={16} />
            <span>{t('github.clone.action')}</span>
          </button>
          {afterCloneActions.map(({ key, icon: Icon, shift, keyLabel }) => (
            <button key={key} onClick={() => void run(() => execute(key))}>
              <Icon size={16} />
              <span>{t(key)}</span>
              <kbd>{formatShortcut(keyLabel, shift)}</kbd>
            </button>
          ))}
        </div>
        <section className="recent">
          <h2>{t('recent')}</h2>
          {recent.length > 0 ? (
            <ul>
              {recent.map((project) => (
                <li key={project.path}>
                  <button
                    title={project.path}
                    onClick={() => void run(() => openRecent(project.path))}
                  >
                    <Folder size={15} />
                    <span>
                      <strong>{project.name}</strong>
                      <small>{project.path}</small>
                    </span>
                    <ArrowUpRight size={14} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>{t('emptyRecent')}</p>
          )}
        </section>
      </div>
    </div>
  )
}
