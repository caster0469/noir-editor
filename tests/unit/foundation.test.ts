import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { schemas } from '../../src/shared/ipc'
import { defaultSettings } from '../../src/shared/constants'
import { Files } from '../../src/main/services/files'
import { SettingsService } from '../../src/main/services/settings'
import { decodeText, encodeText } from '../../src/main/services/text'

let temporary: string
let project: string
let outside: string
let files: Files

beforeEach(async () => {
  const base = await mkdtemp(join(tmpdir(), 'noir-unit-'))
  files = new Files()
  const selected = await files.project(base)
  temporary = selected.path
  project = join(temporary, 'project')
  outside = join(temporary, 'project-other')
  await Promise.all([mkdir(project), mkdir(outside)])
  files.scope.setRoot(project)
})

afterEach(async () => {
  await rm(temporary, { recursive: true, force: true })
})

describe('IPC and workspace permissions', () => {
  it('validates types, limits and unexpected fields', () => {
    expect(schemas.read.safeParse('/folder/file').success).toBe(true)
    expect(schemas.read.safeParse('/folder/\0file').success).toBe(false)
    expect(
      schemas.create.safeParse({
        parent: project,
        name: 'app.js',
        kind: 'file',
        extra: true
      }).success
    ).toBe(false)
    expect(schemas.settings.safeParse({ tabSize: 0 }).success).toBe(false)
    expect(schemas.settings.parse({ wrap: true })).toEqual({ wrap: true })
    expect(
      schemas.watch.safeParse({
        directories: [],
        files: new Array(1001).fill(project)
      }).success
    ).toBe(false)
  })

  it('rejects traversal, sibling paths, ambiguous names and another window’s grants', async () => {
    const secret = join(outside, 'private.txt')
    await writeFile(secret, 'private')
    await expect(files.read(secret)).rejects.toMatchObject({ code: 'outside' })
    await expect(
      files.read(project + '/../project-other/private.txt')
    ).rejects.toMatchObject({ code: 'invalid' })
    for (const name of [
      '../escape',
      'CON.txt',
      'a/b',
      'a\\b',
      'x:stream',
      '..',
      'a.'
    ]) {
      await expect(files.create(project, name, 'file')).rejects.toMatchObject({
        code: 'invalid'
      })
    }
    await files.openPicked(secret)
    await expect(files.read(secret)).resolves.toMatchObject({ text: 'private' })
    await expect(files.list(outside)).rejects.toMatchObject({ code: 'outside' })
    await expect(new Files().read(secret)).rejects.toMatchObject({
      code: 'outside'
    })
  })

  it('rejects links in a workspace path', async () => {
    const target = join(outside, 'note.txt')
    await writeFile(target, 'outside')
    const alias = join(project, 'alias')
    await symlink(outside, alias, 'junction')
    await expect(files.list(alias)).rejects.toMatchObject({ code: 'link' })
    await expect(files.read(join(alias, 'note.txt'))).rejects.toMatchObject({
      code: 'link'
    })
  })
})

describe('file operations', () => {
  it('creates, edits and renames files without losing byte format', async () => {
    const folder = await files.create(project, 'src', 'directory')
    const entry = await files.create(folder.path, 'app.ts', 'file')
    await expect(
      files.create(folder.path, 'app.ts', 'file')
    ).rejects.toBeDefined()
    const initial = await files.read(entry.path)
    const newContent = {
      text: 'const message = "日本語"\n',
      encoding: 'utf8-bom',
      eol: 'crlf'
    } as const
    const saved = await files.save(entry.path, newContent, initial.revision)
    expect(saved).toMatchObject(newContent)
    expect(await readFile(entry.path)).toEqual(
      Buffer.from('\uFEFFconst message = "日本語"\r\n')
    )
    const moved = await files.rename(entry.path, 'index.ts')
    expect(await files.list(folder.path)).toEqual([moved])
    expect(await files.read(moved.path)).toMatchObject({
      revision: saved.revision
    })
  })

  it('preserves external changes and refuses binary content', async () => {
    const { path } = await files.create(project, 'sample.txt', 'file')
    const initial = await files.read(path)
    await writeFile(path, 'external')
    await expect(
      files.save(
        path,
        { text: 'editor', encoding: 'utf8', eol: 'none' },
        initial.revision
      )
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await readFile(path, 'utf8')).toBe('external')
    await writeFile(path, Buffer.of(0xff, 0xfe, 0x00))
    await expect(files.read(path)).rejects.toMatchObject({
      code: 'unsupported'
    })
  })

  it('keeps UTF-8 BOM and mixed line endings on round trip', () => {
    const source = Buffer.from('\uFEFF日本語\r\nABC\rDEF\n')
    const decoded = decodeText(source)
    expect(decoded).toEqual({
      text: '日本語\nABC\nDEF\n',
      encoding: 'utf8-bom',
      eol: 'mixed',
      lineEndings: ['crlf', 'cr', 'lf']
    })
    expect(encodeText(decoded)).toEqual(source)
    expect(decodeText(Buffer.alloc(0))).toMatchObject({
      eol: 'none',
      encoding: 'utf8'
    })
    expect(() => decodeText(Buffer.of(0x00))).toThrow('unsupported')
  })
})

describe('settings', () => {
  it('backs up invalid JSON and serializes concurrent settings updates', async () => {
    const path = join(temporary, 'settings.json')
    const notify = vi.fn()
    await writeFile(path, '{"preferences":{"tabSize":-1}}')
    const settings = new SettingsService(path, notify)
    await settings.load('ja-JP')
    expect(settings.value.preferences).toEqual({
      ...defaultSettings.preferences,
      locale: 'ja'
    })
    const backup = (await readdir(temporary)).find((file) =>
      file.startsWith('settings.json.corrupt-')
    )
    expect(backup).toBeDefined()
    expect(await readFile(join(temporary, backup ?? ''), 'utf8')).toContain(
      '"tabSize":-1'
    )
    await Promise.all([
      settings.update({ wrap: true }),
      settings.update({ tabSize: 4 }),
      settings.remember({ path: project, name: 'project' })
    ])
    const reopened = new SettingsService(path, () => undefined)
    await reopened.load('en')
    expect(reopened.value).toEqual({
      preferences: {
        ...defaultSettings.preferences,
        locale: 'ja',
        wrap: true,
        tabSize: 4
      },
      recent: [{ path: project, name: 'project' }]
    })
    expect(notify).toHaveBeenCalledTimes(3)
  })
})
