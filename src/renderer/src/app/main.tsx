import { noir } from '../services/platform'
import { createRoot } from 'react-dom/client'
import { defaultSettings } from '../../../shared/constants'
import type { Command } from '../../../shared/ipc'
import { isMac } from '../components/Welcome'
import {
  applySettings,
  decideWindowClose,
  editorComposing,
  execute,
  fileChanges,
  formatActiveTab,
  run,
  setup
} from '../features/actions'
import { localized } from '../locales'
import { session, setSession, toggleTerminal } from '../stores/session'
import '../styles/base.css'
import { applyTheme } from '../theme/css'
import { App } from './App'

const subscriptions = Promise.all([
  noir.on('settingsChanged', (settings) => {
    void applySettings(settings)
  }),
  noir.on('filesChanged', (paths) => void run(() => fileChanges(paths), false)),
  noir.on('watchFailed', (error) => setSession({ error })),
  noir.on('command', (command) => void run(() => execute(command))),
  noir.on('closeRequested', (id) => void decideWindowClose(id)),
  noir.on('lspDiagnostics', ({ path, diagnostics }) => {
    setSession((state) => {
      const next = { ...state.diagnostics }
      if (diagnostics.length) next[path] = diagnostics
      else delete next[path]
      return { diagnostics: next }
    })
    void import('../features/editors').then(({ applyDiagnostics }) =>
      applyDiagnostics(path, diagnostics)
    )
  }),
  noir.on('lspStatus', (status) => {
    setSession((state) => ({
      lspStatus: { ...state.lspStatus, [status.language]: status }
    }))
    void import('../features/editors').then(({ handleLspStatusChange }) =>
      handleLspStatusChange(status.language, status.state)
    )
  })
])

const common: Record<string, Command> = {
  o: 'openFile',
  'shift+o': 'openFolder',
  s: 'save',
  'shift+s': 'saveAs',
  'alt+s': 'saveAll',
  w: 'closeTab',
  'shift+n': 'newWindow',
  f: 'find',
  'shift+f': 'searchWorkspace',
  b: 'toggleSidebar',
  p: 'quickOpen',
  ',': 'preferences'
}
const platform: Record<string, Command> = isMac
  ? { 'alt+f': 'replace' }
  : { h: 'replace' }

const keydown = (event: KeyboardEvent) => {
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    editorComposing() ||
    event.getModifierState('AltGraph')
  )
    return
  if (
    event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.altKey &&
    (event.code === 'Backquote' || event.key === '`')
  ) {
    if (!session().ready) return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) toggleTerminal()
    return
  }
  if (
    event.shiftKey &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    (event.code === 'KeyF' || event.key.toLowerCase() === 'f')
  ) {
    if (
      !session().ready ||
      session().active === null ||
      (event.target instanceof Element &&
        event.target.closest('.terminal-screen'))
    )
      return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) void run(() => formatActiveTab())
    return
  }
  if (
    (event.target instanceof Element &&
      event.target.closest('.terminal-screen')) ||
    (isMac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)
  )
    return
  const physical = event.code.startsWith('Key')
    ? event.code.slice(3).toLowerCase()
    : event.key.toLowerCase()
  const key = `${event.altKey ? 'alt+' : ''}${event.shiftKey ? 'shift+' : ''}${physical}`
  const command = platform[key] ?? common[key]
  if (!command) return
  event.preventDefault()
  if (event.repeat) return
  void run(() => execute(command))
}
document.addEventListener('keydown', keydown, true)
window.addEventListener(
  'beforeunload',
  () => {
    void subscriptions
      .then((listeners) => {
        for (const unsubscribe of listeners) unsubscribe()
      })
      .catch(() => undefined)
    document.removeEventListener('keydown', keydown, true)
  },
  { once: true }
)

const container = document.getElementById('root')
if (!container) throw new Error('Noir root element is missing.')
applyTheme(document.documentElement, defaultSettings.preferences)
const root = createRoot(container)
void localized.then(() => {
  root.render(<App />)
  return run(async () => {
    await subscriptions
    await setup()
  })
})
