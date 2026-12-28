import { lazy, Suspense, useEffect, useState } from 'react'
import {
  AlertCircle,
  Braces,
  CircleUser,
  FileText,
  Folders,
  GitBranch,
  Play,
  Search,
  Settings2,
  Terminal,
  X
} from 'lucide-react'
import type { GitHubUser } from '../../../shared/ipc'
import { CloneRepoModal } from '../components/CloneRepoModal'
import { Explorer } from '../components/Explorer'
import { GitHubModal } from '../components/GitHubModal'
import { IconButton } from '../components/IconButton'
import { QuickOpenModal } from '../components/QuickOpenModal'
import { Settings } from '../components/Settings'
import { SourceControl } from '../components/SourceControl'
import { StatusBar } from '../components/StatusBar'
import { UpdatePromptModal } from '../components/UpdatePromptModal'
import { Welcome } from '../components/Welcome'
import { WorkspaceSearch } from '../components/WorkspaceSearch'
import { execute, run } from '../features/actions'
import { checkForUpdates } from '../features/updater'
import { locale } from '../locales'
import { githubAuthStatus } from '../services/platform'
import {
  setSession,
  showProblems,
  toggleTerminal,
  useSession
} from '../stores/session'

const EditorPane = lazy(() => import('../components/EditorPane'))
const ProblemsPanel = lazy(() => import('../components/ProblemsPanel'))
const RunManager = lazy(() => import('../components/RunManager'))
const TerminalPanel = lazy(() => import('../components/TerminalPanel'))

export function App() {
  const ready = useSession((state) => state.ready)
  const { recent, preferences } = useSession((state) => state.settings)
  const project = useSession((state) => state.project)
  const active = useSession((state) => state.active)
  const sidebar = useSession((state) => state.sidebar)
  const terminalPanel = useSession((state) => state.terminalPanel)
  const terminalVisible = terminalPanel === 'visible'
  const outputVisible = useSession((state) => state.outputVisible)
  const problemsVisible = useSession((state) => state.problemsVisible)
  const diagnostics = useSession((state) => state.diagnostics)
  const problemCount = Object.values(diagnostics).reduce(
    (sum, list) => sum + list.length,
    0
  )
  const [runView, setRunView] = useState<'unopened' | 'visible' | 'hidden'>(
    'unopened'
  )
  const sidebarView = useSession((state) => state.sidebarView)
  const searchFocusTick = useSession((state) => state.searchFocusTick)
  const [outputHost, setOutputHost] = useState<HTMLDivElement | null>(null)
  const runVisible = runView === 'visible'
  const showOutput = () =>
    setSession((state) => ({
      outputVisible: true,
      problemsVisible: false,
      terminalPanel: state.terminalPanel === 'unopened' ? 'unopened' : 'hidden'
    }))
  const showSettings = useSession((state) => state.showSettings)
  const showQuickOpen = useSession((state) => state.showQuickOpen)
  const showUpdatePrompt = useSession((state) => state.showUpdatePrompt)
  const error = useSession((state) => state.error)
  const [showGitHub, setShowGitHub] = useState(false)
  const [showCloneRepo, setShowCloneRepo] = useState(false)
  const [githubUser, setGithubUser] = useState<GitHubUser | null>(null)
  const t = locale.t.bind(locale)

  useEffect(() => {
    if (searchFocusTick > 0) setRunView((prev) => (prev === 'visible' ? 'hidden' : prev))
  }, [searchFocusTick])

  useEffect(() => {
    if (!ready) return
    let active = true
    const load = async () => {
      const result = await githubAuthStatus()
      if (active && result.ok) {
        setGithubUser(result.value.user)
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [ready])

  useEffect(() => {
    if (!ready) return
    void checkForUpdates({ silent: true })
  }, [ready])

  const explorerActive = sidebar && !runVisible && sidebarView === 'explorer'
  const searchActive = sidebar && !runVisible && sidebarView === 'search'
  const sourceControlActive =
    sidebar && !runVisible && sidebarView === 'sourceControl'

  function selectSidebar(view: 'explorer' | 'search' | 'sourceControl') {
    const focusSearch =
      view === 'search'
        ? { searchFocusTick: searchFocusTick + 1 }
        : {}
    if (runVisible) {
      setRunView('hidden')
      setSession({ sidebar: true, sidebarView: view, ...focusSearch })
    } else if (!sidebar) {
      setSession({ sidebar: true, sidebarView: view, ...focusSearch })
    } else if (sidebarView !== view) {
      setSession({ sidebarView: view, ...focusSearch })
    } else {
      void run(() => execute('toggleSidebar'))
    }
  }

  return (
    <div className="app">
      <div className="workbench">
        <nav className="activity" aria-label="NoirCodeEditor">
          <div className="activity-brand" aria-hidden="true">
            <Braces size={18} />
          </div>
          <IconButton
            label={t(explorerActive ? 'hideExplorer' : 'showExplorer')}
            aria-pressed={explorerActive}
            onClick={() => selectSidebar('explorer')}
          >
            <Folders />
          </IconButton>
          <IconButton
            label={t(searchActive ? 'search.hide' : 'search.show')}
            aria-pressed={searchActive}
            disabled={!ready}
            onClick={() => selectSidebar('search')}
          >
            <Search />
          </IconButton>
          <IconButton
            label={t(sourceControlActive ? 'git.hide' : 'git.show')}
            aria-pressed={sourceControlActive}
            disabled={!ready}
            onClick={() => selectSidebar('sourceControl')}
          >
            <GitBranch />
          </IconButton>
          <IconButton
            label={t('openFile')}
            onClick={() => void run(() => execute('openFile'))}
          >
            <FileText />
          </IconButton>
          <IconButton
            label={t('runner.title')}
            aria-pressed={runVisible}
            disabled={!ready}
            onClick={() => setRunView(runVisible ? 'hidden' : 'visible')}
          >
            <Play />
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
            className={`activity-account${githubUser ? ' is-connected' : ''}`}
            label={
              githubUser
                ? t('github.signedInAs', { login: githubUser.login })
                : t('github.title')
            }
            aria-pressed={showGitHub}
            disabled={!ready}
            onClick={() => setShowGitHub(true)}
          >
            <CircleUser />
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
        {sidebar &&
          !runVisible &&
          (sidebarView === 'explorer' ? (
            <Explorer />
          ) : sidebarView === 'search' ? (
            <WorkspaceSearch />
          ) : (
            <SourceControl onCloneRepo={() => setShowCloneRepo(true)} />
          ))}
        {runView !== 'unopened' && (
          <Suspense fallback={null}>
            <RunManager
              key={project?.path}
              project={project}
              visible={runVisible}
              outputHost={outputHost}
              outputVisible={outputVisible}
              showOutput={showOutput}
            />
          </Suspense>
        )}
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
            ) : active !== null ? (
              <Suspense fallback={null}>
                <EditorPane />
              </Suspense>
            ) : project ? (
              <div className="empty-editor">
                <Braces size={28} strokeWidth={1.25} />
                <p>{t('noTab')}</p>
              </div>
            ) : (
              <Welcome
                recent={recent}
                onCloneRepo={() => setShowCloneRepo(true)}
              />
            )}
          </main>
          {(terminalVisible || outputVisible || problemsVisible) && (
            <div
              className="bottom-views"
              role="group"
              aria-label={t('runner.bottomPanel')}
            >
              <button
                type="button"
                aria-pressed={problemsVisible}
                onClick={showProblems}
              >
                {problemCount > 0
                  ? `${t('problems.title')} (${problemCount})`
                  : t('problems.title')}
              </button>
              <button
                type="button"
                aria-pressed={terminalVisible}
                onClick={() =>
                  setSession({
                    terminalPanel: 'visible',
                    outputVisible: false,
                    problemsVisible: false
                  })
                }
              >
                {t('terminal.title')}
              </button>
              <button
                type="button"
                aria-pressed={outputVisible}
                onClick={() => {
                  if (runView === 'unopened') setRunView('hidden')
                  showOutput()
                }}
              >
                {t('runner.output')}
              </button>
              {(outputVisible || problemsVisible) && (
                <IconButton
                  label={
                    problemsVisible
                      ? t('problems.hide')
                      : t('runner.hideOutput')
                  }
                  onClick={() =>
                    setSession({ outputVisible: false, problemsVisible: false })
                  }
                >
                  <X size={15} />
                </IconButton>
              )}
            </div>
          )}
          {problemsVisible && (
            <Suspense fallback={null}>
              <ProblemsPanel />
            </Suspense>
          )}
          <div
            className="run-output-host"
            ref={setOutputHost}
            hidden={!outputVisible}
          />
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
      <Settings
        open={showSettings}
        preferences={preferences}
        onClose={() =>
          setSession({ showSettings: false, settingsSection: undefined })
        }
      />
      <GitHubModal
        open={showGitHub}
        user={githubUser}
        onUserChange={setGithubUser}
        onClose={() => setShowGitHub(false)}
      />
      <CloneRepoModal
        open={showCloneRepo}
        user={githubUser}
        onUserChange={setGithubUser}
        onOpenAuth={() => setShowGitHub(true)}
        onClose={() => setShowCloneRepo(false)}
      />
      <QuickOpenModal
        open={showQuickOpen}
        project={project}
        onClose={() => setSession({ showQuickOpen: false })}
      />
      <UpdatePromptModal
        open={showUpdatePrompt}
        onClose={() => setSession({ showUpdatePrompt: false })}
      />
    </div>
  )
}
