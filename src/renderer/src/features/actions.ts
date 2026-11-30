import { redo, undo } from '@codemirror/commands'
import { openSearchPanel } from '@codemirror/search'
import type { Command, Document, Entry, Project } from '../../../shared/ipc'
import type { Preferences, Settings } from '../../../shared/settings'
import { locale } from '../locales'
import { patchTab, session, setSession } from '../stores/session'
import { contentOf, sameContent } from '../stores/tabs'
import type { Tab } from '../stores/tabs'
import { applyTheme } from '../theme/css'
import { clientError, unwrap, within } from './client'
import {
  activate,
  addState,
  applyPreferences,
  currentView,
  getState,
  removeState,
  renameState,
  replaceState
} from './editors'

let nextTab = 0
let tail = Promise.resolve()
const watching = new Set<string>()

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
    applyPreferences(settings.preferences)
  }
  setSession({ settings })
}

export async function updateSettings(patch: Partial<Preferences>) {
  await applySettings(await unwrap(window.noir.settings(patch)))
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
    const entries = await unwrap(window.noir.list(path))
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
    window.noir.watch({ directories, files: tabs.map((tab) => tab.file.path) })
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
  setSession({ project, directories: {}, expanded: [], sidebar: true })
  if (project) {
    await loadDirectory(project.path)
    await syncWatch()
    // Reconcile entries that changed before the first watcher became ready.
    await loadDirectory(project.path)
  }
}

function addTab(file: Document) {
  const locked = session().tabs.find((tab) => tab.file.path === file.path)
  if (locked) {
    activate(locked.id)
    return
  }
  if (session().tabs.length >= 1000) {
    setSession({ error: 'access' })
    return
  }
  const id = ++nextTab
  const { doc } = addState(id, file)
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
  activate(id)
}

export async function openPath(path: string) {
  const tab = session().tabs.find((entry) => entry.file.path === path)
  if (tab) activate(tab.id)
  else {
    addTab(await unwrap(window.noir.read(path)))
    await syncWatch()
  }
}

async function pickFile() {
  const file = await unwrap(window.noir.openFile(undefined))
  if (file) {
    addTab(file)
    await syncWatch()
  }
}

export async function openRecent(path: string) {
  await unwrap(window.noir.openRecent(path))
  await setProject(await unwrap(window.noir.project(undefined)))
}

export async function setup() {
  await applySettings(await unwrap(window.noir.bootstrap(undefined)))
  await setProject(await unwrap(window.noir.project(undefined)))
  setSession({ ready: true })
}

async function saveTab(id: number, copy = false) {
  const tab = session().tabs.find((entry) => entry.id === id)
  const doc = getState(id)?.doc
  if (!tab || !doc) return true
  if (!copy && !tab.dirty) return true
  const content = contentOf(tab, doc)
  let saved: Document | null
  try {
    saved = copy
      ? await unwrap(
          window.noir.saveAs({
            path: tab.file.path,
            content,
            openPaths: session().tabs.map((entry) => entry.file.path)
          })
        )
      : await unwrap(
          window.noir.save({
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
  const now = getState(id)?.doc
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
    renameState(id, savedFile.name)
    await syncWatch()
  }
  return true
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
  const choice = await unwrap(window.noir.confirmUnsaved(title.slice(0, 512)))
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
  const remaining = tabs.filter((tab) => !ids.includes(tab.id))
  const index = tabs.findIndex((tab) => tab.id === active)
  for (const id of ids) removeState(id)
  setSession({ tabs: remaining })
  if (active !== null && ids.includes(active))
    activate(remaining[Math.min(index, remaining.length - 1)]?.id ?? null)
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
      await unwrap(window.noir.closeDecision({ id, close }))
    }
  })
}

export async function reloadTab(id: number, ask: boolean) {
  const tab = session().tabs.find((entry) => entry.id === id)
  if (!tab) return
  if (tab.dirty && (!ask || !window.confirm(locale.t('reloadConfirm')))) return
  const before = getState(id)?.doc
  const changed = await unwrap(window.noir.read(tab.file.path))
  if (getState(id)?.doc !== before) {
    patchTab(id, (current) => ({ ...current, status: 'changed' }))
    return
  }
  const { doc } = replaceState(id, changed)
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
  for (const tab of tabs.filter((entry) => affected(entry.file.path))) {
    try {
      const disk = await unwrap(window.noir.read(tab.file.path))
      const current = session().tabs.find(({ id }) => id === tab.id)
      if (!current) continue
      if (disk.revision === current.file.revision) {
        if (current.status)
          patchTab(current.id, (entry) => ({ ...entry, status: undefined }))
      } else if (current.dirty) {
        patchTab(current.id, (entry) => ({ ...entry, status: 'changed' }))
      } else {
        const { doc } = replaceState(current.id, disk)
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
  const entry = await unwrap(window.noir.create({ parent, name, kind }))
  const { project, expanded } = session()
  if (parent !== project?.path && !expanded.includes(parent))
    await toggleFolder(parent)
  await loadDirectory(parent)
  if (kind === 'file') await openPath(entry.path)
}

export async function renameEntry(entry: Entry, parent: string, name: string) {
  const moved = await unwrap(window.noir.rename({ path: entry.path, name }))
  if (entry.path === moved.path) return
  const move = (path: string) =>
    within(entry.path, path) ? moved.path + path.slice(entry.path.length) : path
  const affected = session().tabs.filter((tab) =>
    within(entry.path, tab.file.path)
  )
  for (const tab of affected) {
    const file = {
      ...tab.file,
      path: move(tab.file.path),
      name: tab.file.path === entry.path ? moved.name : tab.file.name
    }
    patchTab(tab.id, (current) => ({ ...current, file }))
    renameState(tab.id, file.name)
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
  const versions = new Map(affected.map(({ id }) => [id, getState(id)?.doc]))
  if (!(await unwrap(window.noir.trash(entry.path)))) return
  const discarded = affected.filter(
    ({ id }) => versions.get(id) === getState(id)?.doc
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
      await unwrap(window.noir.openFolder(undefined))
      return setProject(await unwrap(window.noir.project(undefined)))
    case 'newWindow':
      return unwrap(window.noir.newWindow(undefined))
    case 'toggleSidebar':
      return setSession({ sidebar: !sidebar })
    case 'preferences':
      return setSession({ showSettings: !showSettings })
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
  const view = currentView()
  if (!view || view.composing || showSettings) return
  if (command === 'undo') undo(view)
  else if (command === 'redo') redo(view)
  else if (openSearchPanel(view) && command === 'replace') {
    view.dom
      .querySelector<HTMLInputElement>('.cm-search input[name="replace"]')
      ?.focus()
  }
}
