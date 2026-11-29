import { dialog, ipcMain, shell } from 'electron'
import { basename } from 'node:path'
import { channel } from '../../shared/channels'
import { schemas } from '../../shared/ipc'
import type { Operation, Parsed, Responses, Result } from '../../shared/ipc'
import { nativeStrings } from '../../shared/menu'
import { errorCode, FileError, SerialQueue } from '../services/errors'
import type { SettingsService } from '../services/settings'
import type { WindowSession } from '../windows/session'

export function registerIPC(
  sessions: Map<number, WindowSession>,
  settings: SettingsService,
  newWindow: (project?: { path: string; name: string }) => void
) {
  const mutation = new SerialQueue()
  const words = () => nativeStrings[settings.value.preferences.locale]

  function handle<K extends Operation>(
    name: K,
    action: (
      session: WindowSession,
      input: Parsed<K>
    ) => Promise<Responses[K]> | Responses[K]
  ) {
    ipcMain.handle(
      channel(name),
      async (event, raw: unknown): Promise<Result<Responses[K]>> => {
        const session = sessions.get(event.sender.id)
        const frame = event.senderFrame
        if (
          !session ||
          session.window.webContents !== event.sender ||
          !frame ||
          frame !== event.sender.mainFrame ||
          frame.url !== session.url
        ) {
          return { ok: false, error: 'access' }
        }
        const input = schemas[name].safeParse(raw)
        if (!input.success) return { ok: false, error: 'invalid' }
        try {
          return {
            ok: true,
            value: await action(session, input.data as Parsed<K>)
          }
        } catch (error) {
          return { ok: false, error: errorCode(error) }
        }
      }
    )
  }

  async function selectProject(
    session: WindowSession,
    path: string,
    recent = false
  ) {
    const project = await session.files.project(path)
    if (recent && project.path !== path) throw new FileError('outside')
    await settings.remember(project)
    if (session.window.isDestroyed()) throw new FileError('access')
    if (session.files.scope.root && session.files.scope.root !== project.path) {
      newWindow(project)
    } else {
      session.files.scope.setRoot(project.path)
    }
    return project
  }

  handle('bootstrap', (session) => {
    session.rendererReady = true
    return settings.value
  })
  handle('project', ({ files }) =>
    files.scope.root
      ? {
          path: files.scope.root,
          name: basename(files.scope.root) || files.scope.root
        }
      : null
  )
  handle('openFolder', async (session) => {
    const result = await dialog.showOpenDialog(session.window, {
      title: words().openFolder,
      properties: ['openDirectory']
    })
    const selected = result.filePaths[0]
    return !result.canceled && selected
      ? selectProject(session, selected)
      : null
  })
  handle('openRecent', (session, path) => {
    if (!settings.value.recent.some((project) => project.path === path))
      throw new FileError('outside')
    return selectProject(session, path, true)
  })
  handle('openFile', async ({ window, files }) => {
    const result = await dialog.showOpenDialog(window, {
      title: words().openFile,
      properties: ['openFile']
    })
    const selected = result.filePaths[0]
    return !result.canceled && selected ? files.openPicked(selected) : null
  })
  handle('list', ({ files }, path) => files.list(path))
  handle('read', ({ files }, path) => files.read(path))
  handle('save', ({ files }, input) =>
    mutation.run(() => files.save(input.path, input.content, input.revision))
  )
  handle('saveAs', async ({ window, files }, input) => {
    await files.scope.verify(input.path, 'file', true).catch((error) => {
      if (errorCode(error) !== 'missing') throw error
    })
    const selection = await dialog.showSaveDialog(window, {
      title: words().saveAs,
      defaultPath: input.path
    })
    if (selection.canceled || !selection.filePath) return null
    const { target, revision } = await files.targetInfo(selection.filePath)
    const comparable = (path: string) =>
      process.platform === 'linux' ? path : path.toLowerCase()
    if (input.openPaths.some((path) => comparable(path) === comparable(target)))
      throw new FileError('openTarget')
    if (process.platform === 'linux' && revision) {
      const answer = await dialog.showMessageBox(window, {
        type: 'warning',
        message: words().overwriteQuestion,
        detail: basename(target),
        buttons: [words().overwrite, words().cancel],
        defaultId: 1,
        cancelId: 1,
        noLink: true
      })
      if (answer.response !== 0) return null
    }
    return mutation.run(() => files.savePicked(target, input.content, revision))
  })
  handle('create', ({ files }, input) =>
    mutation.run(() => files.create(input.parent, input.name, input.kind))
  )
  handle('rename', ({ files }, input) =>
    mutation.run(() => files.rename(input.path, input.name))
  )
  handle('trash', async ({ window, files }, path) => {
    await files.mutable(path)
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning',
      message: words().trashQuestion,
      detail: basename(path),
      buttons: [words().trash, words().cancel],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    })
    if (response !== 0 || window.isDestroyed()) return false
    return mutation.run(async () => {
      await files.mutable(path)
      await shell.trashItem(path)
      return true
    })
  })
  handle('watch', ({ watcher }, input) =>
    watcher.update(input.directories, input.files)
  )
  handle('settings', (_session, input) => settings.update(input))
  handle('newWindow', () => {
    newWindow()
  })
  handle('closeDecision', (session, { id, close }) => {
    setImmediate(() => session.decideClose(id, close))
  })
  handle('confirmUnsaved', async ({ window }, detail) => {
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning',
      message: words().unsaved,
      detail,
      buttons: [words().save, words().discard, words().cancel],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    })
    return response === 0 ? 'save' : response === 1 ? 'discard' : 'cancel'
  })
}
