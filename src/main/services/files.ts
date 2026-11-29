import { constants } from 'node:fs'
import { access, lstat, open, mkdir, readdir, rename } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { maxFileBytes } from '../../shared/constants'
import type { Document, Entry, TextContent } from '../../shared/ipc'
import { writeAtomic } from './atomic'
import { FileError, isErrno } from './errors'
import { AccessScope, childPath, pickerPath } from './paths'
import { decodeText, encodeText, revisionOf } from './text'

async function getBytes(path: string, verify: () => Promise<unknown>) {
  await verify()
  const before = await lstat(path)
  if (!before.isFile() || before.nlink !== 1) throw new FileError('unsupported')
  const flags =
    constants.O_RDONLY |
    (constants.O_NOFOLLOW ?? 0) |
    (constants.O_NONBLOCK ?? 0)
  const file = await open(path, flags)
  try {
    const stat = await file.stat()
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.ino !== before.ino ||
      stat.dev !== before.dev
    ) {
      throw new FileError('conflict')
    }
    await verify()
    if (stat.size > maxFileBytes) throw new FileError('tooLarge')
    const buffers: Buffer[] = []
    let length = 0
    while (true) {
      const block = Buffer.allocUnsafe(
        Math.min(64 * 1024, maxFileBytes + 1 - length)
      )
      const { bytesRead } = await file.read(block, 0, block.length, null)
      if (!bytesRead) break
      length += bytesRead
      if (length > maxFileBytes) throw new FileError('tooLarge')
      buffers.push(block.subarray(0, bytesRead))
    }
    const after = await file.stat()
    if (
      stat.size !== after.size ||
      stat.mtimeMs !== after.mtimeMs ||
      stat.ctimeMs !== after.ctimeMs
    ) {
      throw new FileError('conflict')
    }
    return { bytes: Buffer.concat(buffers, length), mode: stat.mode & 0o777 }
  } finally {
    await file.close()
  }
}

function document(path: string, bytes: Buffer): Document {
  return {
    path,
    name: basename(path),
    revision: revisionOf(bytes),
    ...decodeText(bytes)
  }
}

export class Files {
  readonly scope = new AccessScope()

  async project(path: string) {
    const canonical = await pickerPath(path)
    if (!(await lstat(canonical)).isDirectory()) throw new FileError('invalid')
    return { path: canonical, name: basename(canonical) || canonical }
  }

  async openPicked(path: string) {
    const target = await pickerPath(path)
    const { bytes } = await getBytes(target, () =>
      this.scope.verifyPicker(target)
    )
    const result = document(target, bytes)
    this.scope.grantFile(target)
    return result
  }

  async list(path: string): Promise<Entry[]> {
    await this.scope.verify(path, 'workspace')
    const entries = await readdir(path, { withFileTypes: true })
    await this.scope.verify(path, 'workspace')
    return entries
      .flatMap((entry): Entry[] => {
        if (entry.name.startsWith('.noir-') && entry.name.endsWith('.tmp'))
          return []
        const kind = entry.isSymbolicLink()
          ? 'link'
          : entry.isDirectory()
            ? 'directory'
            : entry.isFile()
              ? 'file'
              : null
        return kind
          ? [{ path: join(path, entry.name), name: entry.name, kind }]
          : []
      })
      .sort(
        (a, b) =>
          Number(b.kind === 'directory') - Number(a.kind === 'directory') ||
          a.name.localeCompare(b.name, undefined, { numeric: true })
      )
  }

  async read(path: string) {
    const { bytes } = await getBytes(path, () =>
      this.scope.verify(path, 'file')
    )
    return document(path, bytes)
  }

  async save(path: string, content: TextContent, expected: string) {
    return this.saveTo(path, content, expected, () =>
      this.scope.verify(path, 'file')
    )
  }

  async targetInfo(path: string) {
    const target = await pickerPath(path, true)
    try {
      const { bytes } = await getBytes(target, () =>
        this.scope.verifyPicker(target)
      )
      return { target, revision: revisionOf(bytes) }
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) throw error
      return { target, revision: null }
    }
  }

  async savePicked(
    path: string,
    content: TextContent,
    expected: string | null
  ) {
    const saved = await this.saveTo(path, content, expected, () =>
      this.scope.verifyPicker(path, expected === null)
    )
    this.scope.grantFile(path)
    return saved
  }

  async create(
    parent: string,
    name: string,
    kind: 'file' | 'directory'
  ): Promise<Entry> {
    await this.scope.verify(parent, 'workspace')
    const path = childPath(parent, name)
    await this.scope.verify(path, 'workspace', true)
    if (kind === 'directory') await mkdir(path)
    else await (await open(path, 'wx')).close()
    return { path, name, kind }
  }

  async rename(path: string, name: string): Promise<Entry> {
    await this.mutable(path)
    const target = childPath(dirname(path), name)
    const stat = await lstat(path)
    if (!stat.isDirectory() && !stat.isFile())
      throw new FileError('unsupported')
    if (path !== target) {
      await this.scope.verify(target, 'workspace', true)
      try {
        const existing = await lstat(target)
        const caseOnly =
          process.platform !== 'linux' &&
          path.toLowerCase() === target.toLowerCase() &&
          existing.ino === stat.ino &&
          existing.dev === stat.dev
        if (!caseOnly) throw new FileError('exists')
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) throw error
      }
      await this.mutable(path)
      await rename(path, target)
      this.scope.moveGrant(path, target)
    }
    return {
      path: target,
      name,
      kind: stat.isDirectory() ? 'directory' : 'file'
    }
  }

  async mutable(path: string) {
    await this.scope.verify(path, 'workspace')
    if (path === this.scope.root) throw new FileError('invalid')
  }

  private async saveTo(
    path: string,
    content: TextContent,
    expected: string | null,
    verify: () => Promise<unknown>
  ) {
    await verify()
    const output = encodeText(content)
    const checkRevision = async () => {
      try {
        const current = await getBytes(path, verify)
        if (revisionOf(current.bytes) !== expected)
          throw new FileError('conflict')
        await access(path, constants.W_OK)
        return current.mode
      } catch (error) {
        if (isErrno(error, 'ENOENT')) {
          if (expected === null) return undefined
          throw new FileError('conflict')
        }
        throw error
      }
    }
    const mode = await checkRevision()
    await writeAtomic(path, output, {
      mode,
      exclusive: expected === null,
      validate: async () => {
        await checkRevision()
      }
    })
    return document(path, output)
  }
}
