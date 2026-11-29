import { mkdir, readFile, rename } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { defaultSettings } from '../../shared/constants'
import { settingsSchema } from '../../shared/settings'
import type { Preferences, Settings } from '../../shared/settings'
import type { Project } from '../../shared/ipc'
import { writeAtomic } from './atomic'
import { isErrno, SerialQueue } from './errors'

export class SettingsService {
  private current = defaultSettings
  private readonly queue = new SerialQueue()

  constructor(
    private readonly path: string,
    private readonly notify: (value: Settings) => void
  ) {}

  get value() {
    return this.current
  }

  async load(locale: string) {
    const fallback = settingsSchema.parse({
      preferences: { locale: locale.startsWith('ja') ? 'ja' : 'en' }
    })
    await mkdir(dirname(this.path), { recursive: true })
    try {
      const raw = await readFile(this.path, 'utf8')
      try {
        this.current = settingsSchema.parse(JSON.parse(raw))
        return
      } catch {
        await rename(this.path, `${this.path}.corrupt-${randomUUID()}`)
      }
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) throw error
    }
    this.current = fallback
    await this.persist(fallback)
  }

  update(patch: Partial<Preferences>) {
    return this.change((current) => ({
      ...current,
      preferences: { ...current.preferences, ...patch }
    }))
  }

  remember(project: Project) {
    return this.change((current) => ({
      ...current,
      recent: [
        project,
        ...current.recent.filter(({ path }) => path !== project.path)
      ].slice(0, 12)
    }))
  }

  private change(update: (current: Settings) => Settings) {
    return this.queue.run(async () => {
      const next = settingsSchema.parse(update(this.current))
      await this.persist(next)
      this.current = next
      this.notify(next)
      return next
    })
  }

  private persist(settings: Settings) {
    return writeAtomic(this.path, JSON.stringify(settings, null, 2) + '\n')
  }
}
