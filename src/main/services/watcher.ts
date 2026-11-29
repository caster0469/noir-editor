import { lstat } from 'node:fs/promises'
import { basename } from 'node:path'
import { watch } from 'chokidar'
import type { FSWatcher } from 'chokidar'
import type { ErrorCode } from '../../shared/ipc'
import { errorCode, FileError, SerialQueue } from './errors'
import type { AccessScope } from './paths'

const heavy = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.next'])

export class WorkspaceWatcher {
  private readonly watchers = new Map<string, FSWatcher>()
  private readonly queue = new SerialQueue()
  private readonly pending = new Set<string>()
  private timer?: ReturnType<typeof setTimeout>
  private disposed = false

  constructor(
    private readonly scope: AccessScope,
    private readonly notify: (paths: string[]) => void,
    private readonly notifyError: (error: ErrorCode) => void
  ) {}

  update(directories: string[], files: string[]) {
    return this.queue.run(async () => {
      if (this.disposed) return
      const wanted = new Map([
        ...directories.map((path) => [path, 'workspace'] as const),
        ...files.map((path) => [path, 'file'] as const)
      ])
      for (const [path, watcher] of this.watchers) {
        if (!wanted.has(path)) {
          this.watchers.delete(path)
          await watcher.close()
        }
      }
      for (const [path, scope] of wanted) {
        if (this.disposed) return
        if (this.watchers.has(path)) continue
        try {
          await this.scope.verify(path, scope, scope === 'file')
          if (scope === 'workspace' && !(await lstat(path)).isDirectory())
            throw new FileError('invalid')
          if (scope === 'file' && !(await lstat(path)).isFile())
            throw new FileError('invalid')
        } catch (error) {
          if (errorCode(error) === 'missing') continue
          throw error
        }
        if (this.disposed) return
        const watcher = watch(path, {
          depth: 0,
          ignoreInitial: true,
          followSymlinks: false,
          ignored: (candidate) =>
            candidate !== path &&
            (heavy.has(basename(candidate)) ||
              (basename(candidate).startsWith('.noir-') &&
                basename(candidate).endsWith('.tmp')))
        })
        watcher.on('all', (_event, changed) => this.collect(changed))
        watcher.on('ready', () => {
          if (scope === 'file') this.collect(path)
        })
        watcher.on('error', (error) => {
          if (!this.disposed) this.notifyError(errorCode(error))
        })
        this.watchers.set(path, watcher)
      }
    })
  }

  private collect(path: string) {
    if (this.disposed) return
    this.pending.add(path)
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (!this.disposed) this.notify([...this.pending])
      this.pending.clear()
    }, 90)
  }

  dispose() {
    this.disposed = true
    clearTimeout(this.timer)
    this.pending.clear()
    void this.queue.run(async () => {
      await Promise.allSettled(
        [...this.watchers.values()].map((watcher) => watcher.close())
      )
      this.watchers.clear()
    })
  }
}
