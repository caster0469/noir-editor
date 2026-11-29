import type { BrowserWindow } from 'electron'
import { channel } from '../../shared/channels'
import type { EventName, Events } from '../../shared/ipc'
import { Files } from '../services/files'
import { WorkspaceWatcher } from '../services/watcher'

export class WindowSession {
  readonly files = new Files()
  readonly watcher: WorkspaceWatcher
  rendererReady = false
  private nextClose = 0
  private pendingClose?: number
  private resolveClose?: (close: boolean) => void
  private approved = false

  constructor(
    readonly window: BrowserWindow,
    readonly url: string
  ) {
    this.watcher = new WorkspaceWatcher(
      this.files.scope,
      (paths) => this.send('filesChanged', paths),
      (error) => this.send('watchFailed', error)
    )

    window.on('close', (event) => {
      if (
        this.approved ||
        !this.rendererReady ||
        window.webContents.isCrashed()
      )
        return
      event.preventDefault()
      if (this.pendingClose !== undefined) return
      this.pendingClose = ++this.nextClose
      this.send('closeRequested', this.pendingClose)
    })
    window.on('closed', () => {
      this.resolveClose?.(true)
      this.resolveClose = undefined
      this.watcher.dispose()
    })
  }

  send<K extends EventName>(name: K, payload: Events[K]) {
    if (!this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send(channel(name), payload)
    }
  }

  requestClose(): Promise<boolean> {
    if (this.window.isDestroyed()) return Promise.resolve(true)
    return new Promise((resolve) => {
      this.resolveClose = resolve
      this.window.close()
    })
  }

  decideClose(id: number, close: boolean) {
    if (this.pendingClose !== id) return
    this.pendingClose = undefined
    if (close) {
      this.approved = true
      this.window.close()
    } else {
      this.resolveClose?.(false)
      this.resolveClose = undefined
    }
  }
}
