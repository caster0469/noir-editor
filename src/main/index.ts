import { app, BrowserWindow, session as electronSession } from 'electron'
import { join } from 'node:path'
import type { Project } from '../shared/ipc'
import { themes } from '../shared/theme'
import { registerIPC } from './ipc/register'
import { SettingsService } from './services/settings'
import { installMenu } from './windows/menu'
import { WindowSession } from './windows/session'
import {
  packagedRendererUrl,
  registerRendererProtocol
} from './windows/renderer-url'

const sessions = new Map<number, WindowSession>()
const developmentUrl = !app.isPackaged
  ? process.env.ELECTRON_RENDERER_URL
  : undefined
const dev = developmentUrl ? new URL(developmentUrl) : undefined
if (
  dev &&
  (dev.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(dev.hostname))
) {
  throw new Error('Noir requires a loopback development server.')
}
const url = dev?.href ?? packagedRendererUrl

function createWindow(project?: Project) {
  const window = new BrowserWindow({
    title: 'Noir',
    width: 1250,
    height: 800,
    minWidth: 580,
    minHeight: 400,
    backgroundColor: themes.dark.ui.background,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      spellcheck: false
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-frame-navigate', (event) =>
    event.preventDefault()
  )
  window.webContents.on('will-redirect', (event) => event.preventDefault())
  window.webContents.on('will-attach-webview', (event) =>
    event.preventDefault()
  )
  const session = new WindowSession(window, url)
  if (project) session.files.scope.setRoot(project.path)
  const id = window.webContents.id
  sessions.set(id, session)
  window.on('closed', () => sessions.delete(id))
  window.once('ready-to-show', () => window.show())
  window.webContents.on(
    'did-fail-load',
    (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3 && !window.isDestroyed()) window.destroy()
    }
  )
  void window.loadURL(url).catch(() => {
    if (!window.isDestroyed()) window.destroy()
  })
}

async function start() {
  const session = electronSession.defaultSession
  registerRendererProtocol(session, join(__dirname, '../renderer'))
  session.setPermissionRequestHandler((_contents, _permission, answer) =>
    answer(false)
  )
  session.setPermissionCheckHandler(() => false)
  session.setDisplayMediaRequestHandler((_request, answer) => answer({}))
  session.on('will-download', (event) => event.preventDefault())
  let locale: 'en' | 'ja' | undefined
  const settings = new SettingsService(
    join(app.getPath('userData'), 'settings.json'),
    (value) => {
      if (locale !== value.preferences.locale) {
        locale = value.preferences.locale
        installMenu(locale, sessions, createWindow)
      }
      for (const window of sessions.values())
        window.send('settingsChanged', value)
    }
  )
  await settings.load(app.getLocale()).catch(() => {
    process.stderr.write(
      'Noir could not load or create settings. Defaults will be used.\n'
    )
  })
  locale = settings.value.preferences.locale
  installMenu(locale, sessions, createWindow)
  registerIPC(sessions, settings, createWindow)
  createWindow()
  app.on('second-instance', () => {
    const active =
      BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!active) {
      createWindow()
      return
    }
    if (active.isMinimized()) active.restore()
    active.focus()
  })
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
  let quitting = false
  let checking = false
  app.on('before-quit', (event) => {
    if (!sessions.size || quitting) return
    event.preventDefault()
    if (checking) return
    checking = true
    void (async () => {
      for (const window of [...sessions.values()]) {
        if (!(await window.requestClose())) {
          checking = false
          return
        }
      }
      quitting = true
      app.quit()
    })()
  })
}

if (app.requestSingleInstanceLock()) void app.whenReady().then(start)
else app.quit()

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
