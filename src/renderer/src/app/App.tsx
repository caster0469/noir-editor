import { lazy, Suspense } from 'react'
import {
  AlertCircle,
  Braces,
  FileText,
  Folders,
  Settings2,
  Terminal,
  X
} from 'lucide-react'
import { EditorPane } from '../components/EditorPane'
import { Explorer } from '../components/Explorer'
import { IconButton } from '../components/IconButton'
import { Settings } from '../components/Settings'
import { StatusBar } from '../components/StatusBar'
import { Welcome } from '../components/Welcome'
import { execute, run } from '../features/actions'
import { locale } from '../locales'
import { setSession, toggleTerminal, useSession } from '../stores/session'

const TerminalPanel = lazy(() => import('../components/TerminalPanel'))

export function App() {
  const ready = useSession((state) => state.ready)
  const { recent, preferences } = useSession((state) => state.settings)
  const project = useSession((state) => state.project)
  const active = useSession((state) => state.active)
  const sidebar = useSession((state) => state.sidebar)
  const terminalPanel = useSession((state) => state.terminalPanel)
  const terminalVisible = terminalPanel === 'visible'
  const showSettings = useSession((state) => state.showSettings)
  const error = useSession((state) => state.error)
  const t = locale.t.bind(locale)

  return (
    <div className="app">
      <div className="workbench">
        <nav className="activity" aria-label="Noir">
          <div className="activity-brand" aria-hidden="true">
            <Braces size={18} />
          </div>
          <IconButton
            label={t(sidebar ? 'hideExplorer' : 'showExplorer')}
            aria-pressed={sidebar}
            onClick={() => void run(() => execute('toggleSidebar'))}
          >
            <Folders />
          </IconButton>
          <IconButton
            label={t('openFile')}
            onClick={() => void run(() => execute('openFile'))}
          >
            <FileText />
          </IconButton>
          <IconButton
            label={t(terminalVisible ? 'terminal.hide' : 'terminal.show')}
            aria-pressed={terminalVisible}
            disabled={!ready}
            onClick={toggleTerminal}
          >
            <Terminal />
          </IconButton>
          <IconButton
            className="activity-settings"
            label={t('settings')}
            aria-pressed={showSettings}
            onClick={() => void run(() => execute('preferences'))}
          >
            <Settings2 />
          </IconButton>
        </nav>
        {sidebar && <Explorer />}
        <div className="editor-area">
          <main className="main-pane">
            {error && (
              <div className="error-banner" role="alert">
                <AlertCircle size={16} />
                <span>{t(`error.${error}`)}</span>
                <IconButton
                  label={t('close')}
                  onClick={() => setSession({ error: undefined })}
                >
                  <X size={14} />
                </IconButton>
              </div>
            )}
            {!ready ? (
              <div className="empty-editor">{t('initializing')}</div>
            ) : showSettings ? (
              <Settings preferences={preferences} />
            ) : active !== null ? (
              <EditorPane />
            ) : project ? (
              <div className="empty-editor">
                <Braces size={28} strokeWidth={1.25} />
                <p>{t('noTab')}</p>
              </div>
            ) : (
              <Welcome recent={recent} />
            )}
          </main>
          {terminalPanel !== 'unopened' && (
            <Suspense fallback={null}>
              <TerminalPanel
                visible={terminalVisible}
                project={project}
                preferences={preferences}
              />
            </Suspense>
          )}
        </div>
      </div>
      <StatusBar />
    </div>
  )
}
