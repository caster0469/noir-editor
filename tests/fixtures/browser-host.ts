import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import type { BrowserContext, Page } from '@playwright/test'
import type {
  Document,
  EventName,
  Events,
  Operation,
  TextContent
} from '../../src/shared/ipc'
import { defaultSettings } from '../../src/shared/constants'
import { schemas } from '../../src/shared/ipc'
import type { BrowserTestWindow } from './tauri-browser'

const harness =
  '/@fs/' + join(__dirname, 'tauri-browser.ts').replaceAll('\\', '/')
const url = 'http://localhost:1421/'

function within(root: string | undefined, path: string) {
  if (!root) return false
  const child = relative(root, path)
  return (
    child === '' ||
    (!child.startsWith(`..${sep}`) &&
      !child.startsWith('..') &&
      resolve(root, child) === path)
  )
}

async function document(path: string): Promise<Document> {
  const bytes = await readFile(path)
  const raw = bytes.toString('utf8')
  const bom = raw.startsWith('\uFEFF')
  const eol = raw.includes('\r\n') ? 'crlf' : raw.includes('\n') ? 'lf' : 'none'
  return {
    path,
    name: basename(path),
    revision: createHash('sha256').update(bytes).digest('hex'),
    text: (bom ? raw.slice(1) : raw).replaceAll('\r\n', '\n'),
    encoding: bom ? 'utf8-bom' : 'utf8',
    eol
  }
}

function encoded(content: TextContent) {
  const prefix = content.encoding === 'utf8-bom' ? '\uFEFF' : ''
  return (
    prefix +
    (content.eol === 'crlf'
      ? content.text.replaceAll('\n', '\r\n')
      : content.text)
  )
}

type Session = { root?: string; page: Page }

export class BrowserHost {
  private settings = structuredClone(defaultSettings)
  private sessions: Session[] = []
  readonly closeDecisions: { id: number; close: boolean }[] = []

  constructor(
    readonly context: BrowserContext,
    readonly project: string
  ) {}

  async connect(page: Page) {
    const session: Session = { page }
    this.sessions.push(session)
    await page.exposeFunction(
      'noirTestInvoke',
      (command: string, args: unknown) => this.invoke(session, command, args)
    )
    await page.route(url, async (route) => {
      const response = await route.fetch()
      await route.fulfill({
        response,
        body: (await response.text()).replace(
          'src="/src/app/main.tsx"',
          `src="${harness}"`
        )
      })
    })
    await page.goto(url)
  }

  async event<K extends EventName>(page: Page, name: K, payload: Events[K]) {
    const event: { name: EventName; payload: Events[EventName] } = {
      name,
      payload
    }
    await page.evaluate(
      ({ name, payload }) =>
        (window as unknown as BrowserTestWindow).noirTestEvent(name, payload),
      event
    )
  }

  private async invoke(session: Session, command: string, args: unknown) {
    if (
      command !== 'noir' ||
      !args ||
      typeof args !== 'object' ||
      !('request' in args) ||
      !args.request ||
      typeof args.request !== 'object'
    ) {
      throw new Error('Unexpected Tauri command')
    }
    const { operation, input } = args.request as {
      operation: Operation
      input: unknown
    }
    const success = (value: unknown = null) => ({ ok: true, value })
    const failure = (error: string) => ({ ok: false, error })
    const project = () =>
      session.root && { path: session.root, name: basename(session.root) }
    const valid = (path: string) => within(session.root, path)
    switch (operation) {
      case 'bootstrap':
        return success(this.settings)
      case 'watch':
        return success()
      case 'project':
        return success(project() ?? null)
      case 'openFolder':
        session.root = this.project
        return success(project())
      case 'read': {
        const path = schemas.read.parse(input)
        return valid(path) ? success(await document(path)) : failure('outside')
      }
      case 'list': {
        const path = schemas.list.parse(input)
        if (!valid(path)) return failure('outside')
        const entries = await readdir(path, { withFileTypes: true })
        return success(
          entries.map((entry) => ({
            name: entry.name,
            path: join(path, entry.name),
            kind: entry.isDirectory() ? 'directory' : 'file'
          }))
        )
      }
      case 'save': {
        const { path, content, revision } = schemas.save.parse(input)
        if (!valid(path)) return failure('outside')
        if ((await document(path)).revision !== revision)
          return failure('conflict')
        await writeFile(path, encoded(content))
        return success(await document(path))
      }
      case 'saveAs': {
        const { path, content } = schemas.saveAs.parse(input)
        if (!valid(path)) return failure('outside')
        const copy = join(dirname(path), 'copy.ts')
        await writeFile(copy, encoded(content))
        return success(await document(copy))
      }
      case 'confirmUnsaved':
        return success('cancel')
      case 'closeDecision':
        this.closeDecisions.push(schemas.closeDecision.parse(input))
        return success()
      case 'newWindow':
        await this.connect(await this.context.newPage())
        return success()
      case 'settings': {
        Object.assign(this.settings.preferences, schemas.settings.parse(input))
        for (const { page } of this.sessions) {
          await this.event(page, 'settingsChanged', this.settings)
        }
        return success(this.settings)
      }
      case 'create': {
        const { parent, name, kind } = schemas.create.parse(input)
        if (!valid(parent)) return failure('outside')
        const path = join(parent, name)
        if (kind === 'directory') await mkdir(path)
        else await writeFile(path, '', { flag: 'wx' })
        return success({ path, kind, name })
      }
      case 'rename': {
        const { path, name } = schemas.rename.parse(input)
        if (!valid(path)) return failure('outside')
        const target = join(dirname(path), name)
        await rename(path, target)
        return success({ name, path: target, kind: 'file' })
      }
      default:
        throw new Error(`Unexpected browser test operation: ${operation}`)
    }
  }
}
