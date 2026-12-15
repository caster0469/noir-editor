import {
  formatCode,
  installPrettier,
  lspEnsure,
  noir
} from '../services/platform'
import type { Command, Document, Entry, Project } from '../../../shared/ipc'
import type { Preferences, Settings } from '../../../shared/settings'
import { locale } from '../locales'
import { patchTab, session, setSession, useSession } from '../stores/session'
import { contentOf, sameContent } from '../stores/tabs'
import type { Tab } from '../stores/tabs'
import { applyTheme } from '../theme/css'
import { clientError, unwrap, within } from './client'
import {
  clearAllLspDiagnostics,
  notifyLspClose,
  notifyLspOpen,
  notifyLspSave
} from './lsp'
import {
  isInitialWindow,
  readStoredSession,
  saveSessionSnapshot
} from './sessionRestore'

let editor: typeof import('./editors') | undefined
let nextTab = 0
let tail = Promise.resolve()
const watching = new Set<string>()
const autoSaveTimers = new Map<number, ReturnType<typeof setTimeout>>()
const savingTabs = new Set<number>()
const AUTO_SAVE_DELAY_MS = 1000

export function clearAutoSaveTimer(id: number) {
  const timer = autoSaveTimers.get(id)
  if (timer) {
    clearTimeout(timer)
    autoSaveTimers.delete(id)
  }
}

function clearAllAutoSaveTimers() {
  for (const timer of autoSaveTimers.values()) clearTimeout(timer)
  autoSaveTimers.clear()
}

export function scheduleAutoSave(id: number) {
  clearAutoSaveTimer(id)
  if (!session().settings.preferences.autoSave) return
  const tab = session().tabs.find((entry) => entry.id === id)
  if (!tab || !tab.file.path || tab.status) return
  const timer = setTimeout(() => {
    autoSaveTimers.delete(id)
    const current = session().tabs.find((entry) => entry.id === id)
    if (
      !session().settings.preferences.autoSave ||
      !current ||
      !current.dirty ||
      !current.file.path ||
      current.status ||
      savingTabs.has(id)
    ) {
      return
    }
    if (id === session().active && editorComposing()) {
      scheduleAutoSave(id)
      return
    }
    void run(async () => {
      await saveTab(id)
    }, false)
  }, AUTO_SAVE_DELAY_MS)
  autoSaveTimers.set(id, timer)
}

export const editorComposing = () => editor?.currentView()?.composing

export function run(action: () => Promise<void> | void, clearError = true) {
  const next = tail
    .then(async () => {
      if (clearError) setSession({ error: undefined })
      await action()
    })
    .catch((error: unknown) => setSession({ error: clientError(error) }))
  tail = next
  return next
}

export async function applySettings(settings: Settings) {
  if (locale.language !== settings.preferences.locale)
    await locale.changeLanguage(settings.preferences.locale)
  document.documentElement.lang = settings.preferences.locale
  applyTheme(document.documentElement, settings.preferences)
  const previous = session().settings.preferences
  if (
    Object.keys(previous).some(
      (key) =>
        previous[key as keyof Preferences] !==
        settings.preferences[key as keyof Preferences]
    )
  ) {
    editor?.applyPreferences(settings.preferences)
  }
  if (!settings.preferences.autoSave) {
    clearAllAutoSaveTimers()
  }
  setSession({ settings })
}

export async function updateSettings(patch: Partial<Preferences>) {
  await applySettings(await unwrap(noir.settings(patch)))
}

export async function loadDirectory(path: string) {
  if (watching.has(path)) return
  watching.add(path)
  const previous = session().directories[path]
  setSession(({ directories }) => ({
    directories: {
      ...directories,
      [path]: { entries: previous?.entries ?? [], loading: true }
    }
  }))
  try {
    const entries = await unwrap(noir.list(path))
    setSession(({ directories }) => ({
      directories: { ...directories, [path]: { entries } }
    }))
  } catch (error) {
    const code = clientError(error)
    setSession(({ directories }) => ({
      directories: { ...directories, [path]: { entries: [], error: code } }
    }))
    if (code !== 'missing') setSession({ error: code })
  } finally {
    watching.delete(path)
  }
}

async function syncWatch() {
  const { project, expanded, tabs } = session()
  const directories = project
    ? [
        project.path,
        ...expanded.filter(
          (path) =>
            !expanded.some(
              (other) =>
                other !== path &&
                within(other, path) &&
                session().directories[other]?.error === 'missing'
            )
        )
      ].slice(0, 1024)
    : []
  if (tabs.length > 1000) return
  await unwrap(
    noir.watch({ directories, files: tabs.map((tab) => tab.file.path) })
  )
}

export async function toggleFolder(path: string) {
  const { expanded, directories } = session()
  if (expanded.includes(path)) {
    setSession({ expanded: expanded.filter((entry) => !within(path, entry)) })
  } else {
    setSession({ expanded: [...expanded, path] })
    await loadDirectory(path)
    const cached = directories[path]
    if (cached?.error === 'missing') setSession({ error: 'missing' })
  }
  await syncWatch()
}

async function setProject(project: Project | null) {
  if (project?.path === session().project?.path) return
  clearAllLspDiagnostics()
  setSession({
    project,
    directories: {},
    expanded: [],
    sidebar: true,
    showQuickOpen: false
  })
  if (project) {
    void lspEnsure('typeScript').then((result) => {
      if (result.ok) {
        setSession((state) => ({
          lspStatus: { ...state.lspStatus, [result.value.language]: result.value }
        }))
      }
    })
    await loadDirectory(project.path)
    await syncWatch()
    // Reconcile entries that changed before the first watcher became ready.
    await loadDirectory(project.path)
  }
}

async function addTab(file: Document) {
  const editors = (editor ??= await import('./editors'))
  const locked = session().tabs.find((tab) => tab.file.path === file.path)
  if (locked) {
    editors.activate(locked.id)
    return
  }
  if (session().tabs.length >= 1000) {
    setSession({ error: 'access' })
    return
  }
  const id = ++nextTab
  const { doc } = editors.addState(id, file)
  setSession(({ tabs }) => ({
    tabs: [
      ...tabs,
      {
        id,
        file,
        lineCount: doc.lines,
        savedVersion: doc,
        dirty: false,
        eol: file.eol,
        endings: file.lineEndings
      }
    ]
  }))
  editors.activate(id)
  notifyLspOpen(file.path, doc.toString())
}

export async function openPath(path: string) {
  const tab = session().tabs.find((entry) => entry.file.path === path)
  if (tab) editor?.activate(tab.id)
  else {
    await addTab(await unwrap(noir.read(path)))
    await syncWatch()
  }
}

export async function openPathAt(path: string, line: number, column: number) {
  await openPath(path)
  const active = session().active
  if (active !== null) editor?.revealLocation(active, line, column)
}

async function pickFile() {
  const file = await unwrap(noir.openFile(undefined))
  if (file) {
    await addTab(file)
    await syncWatch()
  }
}

export async function openRecent(path: string) {
  await unwrap(noir.openRecent(path))
  await setProject(await unwrap(noir.project(undefined)))
}

export async function syncProject() {
  await setProject(await unwrap(noir.project(undefined)))
}

let sessionSubscribed = false

function ensureSessionPersistence() {
  if (sessionSubscribed) return
  sessionSubscribed = true
  useSession.subscribe((state, prevState) => {
    if (!state.ready) return
    if (
      prevState.ready &&
      state.project === prevState.project &&
      state.tabs === prevState.tabs &&
      state.active === prevState.active
    ) {
      return
    }
    saveSessionSnapshot(state.project, state.tabs, state.active)
  })
}

async function restoreLastProject(
  settings: Settings
): Promise<Project | null> {
  const stored = readStoredSession()
  const lastPath = stored.lastProject
  if (!lastPath) return null
  if (!settings.recent.some((entry) => entry.path === lastPath)) return null
  try {
    const openResult = await noir.openRecent(lastPath)
    if (!openResult.ok) return null
    const projectResult = await noir.project(undefined)
    if (!projectResult.ok || !projectResult.value) return null
    await setProject(projectResult.value)
    return projectResult.value
  } catch {
    return null
  }
}

async function restoreProjectTabs(projectPath: string): Promise<void> {
  const projectSession = readStoredSession().projects[projectPath]
  if (!projectSession || projectSession.tabs.length === 0) return

  for (const filePath of projectSession.tabs) {
    try {
      const result = await noir.read(filePath)
      if (result.ok) {
        await addTab(result.value)
      }
    } catch {
      // Skip missing or inaccessible files silently.
    }
  }

  const currentTabs = session().tabs
  if (currentTabs.length > 0) {
    if (projectSession.active) {
      const activeTab = currentTabs.find(
        (tab) => tab.file.path === projectSession.active
      )
      if (activeTab) {
        editor?.activate(activeTab.id)
      }
    }
    await syncWatch()
  }
}

export async function setup() {
  ensureSessionPersistence()
  const settings = await unwrap(noir.bootstrap(undefined))
  await applySettings(settings)

  const initialProject = await unwrap(noir.project(undefined))
  if (initialProject) {
    await setProject(initialProject)
    if (settings.preferences.restoreSession) {
      await restoreProjectTabs(initialProject.path)
    }
  } else if (settings.preferences.restoreSession && isInitialWindow()) {
    const restoredProject = await restoreLastProject(settings)
    if (restoredProject) {
      await restoreProjectTabs(restoredProject.path)
    }
  } else {
    await setProject(null)
  }

  setSession({ ready: true })
}

async function saveTab(id: number, copy = false) {
  if (savingTabs.has(id)) return true
  clearAutoSaveTimer(id)
  const tab = session().tabs.find((entry) => entry.id === id)
  const initialDoc = editor?.getState(id)?.doc
  if (!tab || !initialDoc) return true
  if (!copy && !tab.dirty) return true
  let doc = initialDoc
  savingTabs.add(id)
  try {
    if (!copy && session().settings.preferences.formatOnSave) {
      const currentText = doc.toString()
      const formatted = await formatCode({
        path: tab.file.path,
        text: currentText
      })
      if (
        formatted.ok &&
        formatted.value.status === 'formatted' &&
        formatted.value.text !== currentText
      ) {
        editor?.applyFormattedText(id, formatted.value.text)
        doc = editor?.getState(id)?.doc ?? doc
      }
    }
    const content = contentOf(tab, doc)
    let saved: Document | null
    try {
      saved = copy
        ? await unwrap(
            noir.saveAs({
              path: tab.file.path,
              content,
              openPaths: session().tabs.map((entry) => entry.file.path)
            })
          )
        : await unwrap(
            noir.save({
              path: tab.file.path,
              content,
              revision: tab.file.revision
            })
          )
    } catch (error) {
      const code = clientError(error)
      if (code === 'conflict' || code === 'missing')
        patchTab(id, (current) => ({ ...current, status: code }))
      throw error
    }
    if (!saved) return false
    const savedFile = saved
    const now = editor?.getState(id)?.doc
    patchTab(id, (current) => {
      const dirty = !!now && !sameContent(doc, now)
      return {
        ...current,
        file: savedFile,
        lineCount: now?.lines ?? doc.lines,
        savedVersion: doc,
        dirty,
        status: undefined,
        eol: dirty ? current.eol : savedFile.eol,
        endings: dirty ? current.endings : savedFile.lineEndings
      }
    })
    if (copy) {
      editor?.renameState(id, savedFile.name, savedFile.path)
      notifyLspClose(tab.file.path)
      notifyLspOpen(savedFile.path, (now ?? doc).toString())
      await syncWatch()
    } else {
      notifyLspSave(savedFile.path, (now ?? doc).toString())
    }
    return true
  } finally {
    savingTabs.delete(id)
  }
}

async function saveAll(targets: Tab[]) {
  let saved = true
  let failure: unknown
  for (const tab of targets) {
    try {
      if (!(await saveTab(tab.id))) saved = false
    } catch (error) {
      failure = error
    }
  }
  if (failure) throw failure
  return saved
}

async function confirmClose(tabs: Tab[]) {
  const edited = tabs.filter((tab) => tab.dirty)
  if (!edited.length) return true
  const title =
    edited.length === 1
      ? (edited[0]?.file.name ?? '')
      : locale.t('saveCount', { count: edited.length })
  const choice = await unwrap(noir.confirmUnsaved(title.slice(0, 512)))
  if (choice === 'save') {
    await saveAll(edited)
    return edited.every(
      (tab) => !session().tabs.find((entry) => entry.id === tab.id)?.dirty
    )
  }
  return choice === 'discard'
}

function dropTabs(ids: number[]) {
  const { tabs, active } = session()
  const dropped = tabs.filter((tab) => ids.includes(tab.id))
  const remaining = tabs.filter((tab) => !ids.includes(tab.id))
  const index = tabs.findIndex((tab) => tab.id === active)
  for (const tab of dropped) notifyLspClose(tab.file.path)
  for (const id of ids) {
    clearAutoSaveTimer(id)
    editor?.removeState(id)
  }
  const currentDiff = session().formatDiff
  setSession({
    tabs: remaining,
    ...(currentDiff && ids.includes(currentDiff.tabId)
      ? { formatDiff: undefined }
      : {})
  })
  if (active !== null && ids.includes(active))
    editor?.activate(
      remaining[Math.min(index, remaining.length - 1)]?.id ?? null
    )
}

export async function closeTab(id: number) {
  const tabs = session().tabs.filter((tab) => tab.id === id)
  if (!(await confirmClose(tabs))) return
  dropTabs([id])
  await syncWatch()
}

export function decideWindowClose(id: number) {
  // End composition by moving focus out of the editor before examining dirty state.
  if (document.activeElement instanceof HTMLElement)
    document.activeElement.blur()
  return run(async () => {
    let close = false
    try {
      close = await confirmClose(session().tabs)
    } finally {
      await unwrap(noir.closeDecision({ id, close }))
    }
  })
}

export async function reloadTab(id: number, ask: boolean) {
  const tab = session().tabs.find((entry) => entry.id === id)
  if (!tab || !editor) return
  if (tab.dirty && (!ask || !window.confirm(locale.t('reloadConfirm')))) return
  const before = editor.getState(id)?.doc
  const changed = await unwrap(noir.read(tab.file.path))
  if (editor.getState(id)?.doc !== before) {
    patchTab(id, (current) => ({ ...current, status: 'changed' }))
    return
  }
  const { doc } = editor.replaceState(id, changed)
  patchTab(id, (current) => ({
    ...current,
    file: changed,
    lineCount: doc.lines,
    savedVersion: doc,
    dirty: false,
    eol: changed.eol,
    endings: changed.lineEndings,
    status: undefined
  }))
}

export async function fileChanges(paths: string[]) {
  const { project, expanded, tabs } = session()
  const affected = (path: string) =>
    paths.some((changed) => within(changed, path) || within(path, changed))
  const directories = project
    ? [project.path, ...expanded].filter(affected)
    : []
  await Promise.all(directories.map(loadDirectory))
  if (!editor) return
  for (const tab of tabs.filter((entry) => affected(entry.file.path))) {
    try {
      const disk = await unwrap(noir.read(tab.file.path))
      const current = session().tabs.find(({ id }) => id === tab.id)
      if (!current) continue
      if (disk.revision === current.file.revision) {
        if (current.status)
          patchTab(current.id, (entry) => ({ ...entry, status: undefined }))
      } else if (current.dirty) {
        patchTab(current.id, (entry) => ({ ...entry, status: 'changed' }))
      } else {
        const { doc } = editor.replaceState(current.id, disk)
        patchTab(current.id, (entry) => ({
          ...entry,
          file: disk,
          lineCount: doc.lines,
          savedVersion: doc,
          status: undefined,
          eol: disk.eol,
          endings: disk.lineEndings
        }))
      }
    } catch (error) {
      patchTab(tab.id, (entry) => ({ ...entry, status: clientError(error) }))
    }
  }
}

export async function createEntry(
  parent: string,
  name: string,
  kind: 'file' | 'directory'
) {
  const entry = await unwrap(noir.create({ parent, name, kind }))
  const { project, expanded } = session()
  if (parent !== project?.path && !expanded.includes(parent))
    await toggleFolder(parent)
  await loadDirectory(parent)
  if (kind === 'file') await openPath(entry.path)
}

export async function renameEntry(entry: Entry, parent: string, name: string) {
  const moved = await unwrap(noir.rename({ path: entry.path, name }))
  if (entry.path === moved.path) return
  const move = (path: string) =>
    within(entry.path, path) ? moved.path + path.slice(entry.path.length) : path
  const affected = session().tabs.filter((tab) =>
    within(entry.path, tab.file.path)
  )
  for (const tab of affected) {
    const oldPath = tab.file.path
    const newPath = move(oldPath)
    const file = {
      ...tab.file,
      path: newPath,
      name: oldPath === entry.path ? moved.name : tab.file.name
    }
    patchTab(tab.id, (current) => ({ ...current, file }))
    editor?.renameState(tab.id, file.name, newPath)
    notifyLspClose(oldPath)
    const text = editor?.getState(tab.id)?.doc.toString() ?? tab.file.text
    notifyLspOpen(newPath, text)
  }
  const { expanded, directories } = session()
  setSession({
    expanded: expanded.map(move),
    directories: Object.fromEntries(
      Object.entries(directories).filter(([path]) => !within(entry.path, path))
    )
  })
  await Promise.all(
    [
      parent,
      ...expanded.filter((path) => within(entry.path, path)).map(move)
    ].map(loadDirectory)
  )
  await syncWatch()
}

export async function trashEntry(entry: Entry, parent: string) {
  const affected = session().tabs.filter((tab) =>
    within(entry.path, tab.file.path)
  )
  if (!(await confirmClose(affected))) return
  const versions = new Map(
    affected.map(({ id }) => [id, editor?.getState(id)?.doc])
  )
  if (!(await unwrap(noir.trash(entry.path)))) return
  const discarded = affected.filter(
    ({ id }) => versions.get(id) === editor?.getState(id)?.doc
  )
  dropTabs(discarded.map(({ id }) => id))
  for (const { id } of affected)
    patchTab(id, (tab) => ({ ...tab, status: 'missing' }))
  const { expanded, directories } = session()
  setSession({
    expanded: expanded.filter((path) => !within(entry.path, path)),
    directories: Object.fromEntries(
      Object.entries(directories).filter(([path]) => !within(entry.path, path))
    )
  })
  await loadDirectory(parent)
  await syncWatch()
}

export async function execute(command: Command) {
  const { active, tabs, sidebar, showSettings } = session()
  switch (command) {
    case 'openFile':
      return pickFile()
    case 'openFolder':
      await unwrap(noir.openFolder(undefined))
      return setProject(await unwrap(noir.project(undefined)))
    case 'newWindow':
      return unwrap(noir.newWindow(undefined))
    case 'toggleSidebar':
      return setSession({ sidebar: !sidebar })
    case 'preferences':
      return setSession({ showSettings: !showSettings })
    case 'quickOpen':
      if (!session().project) return
      return setSession({ showQuickOpen: !session().showQuickOpen })
    case 'searchWorkspace':
      return setSession((state) => ({
        sidebar: true,
        sidebarView: 'search',
        searchFocusTick: state.searchFocusTick + 1
      }))
    case 'saveAll':
      await saveAll(tabs)
      return
    case 'save':
      if (active !== null) await saveTab(active)
      return
    case 'saveAs':
      if (active !== null) await saveTab(active, true)
      return
    case 'closeTab':
      if (showSettings) setSession({ showSettings: false })
      else if (active !== null) await closeTab(active)
      return
  }
  if (!showSettings) editor?.executeCommand(command)
}

let formatNoticeTimer: ReturnType<typeof setTimeout> | undefined

export function clearFormatNotice() {
  if (formatNoticeTimer) {
    clearTimeout(formatNoticeTimer)
    formatNoticeTimer = undefined
  }
  setSession({ formatNotice: undefined })
}

function showFormatNotice(
  kind: 'info' | 'warning' | 'error',
  message: string,
  installTool?: 'prettier'
) {
  if (formatNoticeTimer) clearTimeout(formatNoticeTimer)
  setSession({ formatNotice: { kind, message, installTool } })
  if (!installTool) {
    formatNoticeTimer = setTimeout(() => {
      formatNoticeTimer = undefined
      setSession({ formatNotice: undefined })
    }, 4000)
  }
}

export async function formatActiveTab() {
  const { active, tabs } = session()
  if (active === null) return
  const tab = tabs.find((entry) => entry.id === active)
  const editors = (editor ??= await import('./editors'))
  const doc = editors.getState(active)?.doc
  if (!tab || !doc) return

  clearFormatNotice()
  const before = doc.toString()
  const result = await formatCode({ path: tab.file.path, text: before })
  if (!result.ok) {
    showFormatNotice('error', locale.t(`error.${result.error}`))
    return
  }

  const response = result.value
  switch (response.status) {
    case 'unsupported':
      showFormatNotice('info', locale.t('format.unsupported'))
      return
    case 'notInstalled':
      showFormatNotice(
        'warning',
        locale.t('format.notInstalled', { tool: response.tool }),
        response.tool === 'prettier' ? 'prettier' : undefined
      )
      return
    case 'syntaxError':
      showFormatNotice(
        'error',
        locale.t('format.syntaxError', { message: response.message })
      )
      return
    case 'formatted':
      if (response.text === before) {
        showFormatNotice('info', locale.t('format.alreadyFormatted'))
        return
      }
      setSession({
        formatDiff: {
          tabId: tab.id,
          path: tab.file.path,
          name: tab.file.name,
          before,
          after: response.text
        }
      })
  }
}

export async function installPrettierAndFormat() {
  const result = await installPrettier()
  if (!result.ok) {
    showFormatNotice('error', locale.t(`error.${result.error}`))
    return
  }
  const value = result.value
  if (value.outcome === 'installed') {
    clearFormatNotice()
    await formatActiveTab()
    return
  }
  if (value.outcome === 'npmNotFound') {
    showFormatNotice('error', locale.t('format.npmNotFound'))
    return
  }
  showFormatNotice('error', value.message)
}

export function applyFormatDiff() {
  const diff = session().formatDiff
  if (!diff) return
  editor?.applyFormattedText(diff.tabId, diff.after)
  setSession({ formatDiff: undefined })
  clearFormatNotice()
}

export function cancelFormatDiff() {
  if (!session().formatDiff) return
  setSession({ formatDiff: undefined })
  editor?.currentView()?.focus()
}

