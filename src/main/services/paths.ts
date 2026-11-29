import { lstat, realpath } from 'node:fs/promises'
import {
  basename,
  dirname,
  isAbsolute,
  parse,
  relative,
  resolve,
  sep
} from 'node:path'
import { FileError, isErrno } from './errors'

export function pathInside(root: string, target: string): boolean {
  return (
    target === root || target.startsWith(root.endsWith(sep) ? root : root + sep)
  )
}

export function checkedPath(target: string): string {
  if (
    !isAbsolute(target) ||
    resolve(target) !== target ||
    target.startsWith('\\\\?\\') ||
    target.startsWith('\\\\.\\') ||
    (process.platform === 'win32' &&
      target
        .slice(parse(target).root.length)
        .split(sep)
        .some((part) => part !== '' && /[:. ]$|:/.test(part)))
  ) {
    throw new FileError('invalid')
  }
  return target
}

export function childPath(parent: string, name: string): string {
  if (
    name === '.' ||
    name === '..' ||
    // eslint-disable-next-line no-control-regex -- Windows forbids control characters in file names.
    /[<>:"/\\|?*\u0000-\u001f]|[. ]$/.test(name) ||
    /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name)
  ) {
    throw new FileError('invalid')
  }
  return resolve(parent, name)
}

async function canonicalChain(target: string, missingLeaf: boolean) {
  const root = parse(target).root
  const parts = target.slice(root.length).split(sep).filter(Boolean)
  let current = root
  for (const [index, part] of parts.entries()) {
    current = resolve(current, part)
    try {
      const stat = await lstat(current)
      if (stat.isSymbolicLink()) throw new FileError('link')
      if (index < parts.length - 1 && !stat.isDirectory())
        throw new FileError('missing')
    } catch (error) {
      if (missingLeaf && index === parts.length - 1 && isErrno(error, 'ENOENT'))
        return
      throw error
    }
  }
  const canonical = await realpath(target)
  if (relative(canonical, target) !== '') {
    // Case-insensitive filesystems can return a different spelling for the same path.
    if (
      process.platform !== 'darwin' ||
      canonical.toLowerCase() !== target.toLowerCase()
    ) {
      throw new FileError('link')
    }
  }
}

// Paths returned by a native picker can contain aliases such as /var on macOS.
export async function pickerPath(target: string, missingLeaf = false) {
  try {
    const stat = await lstat(target)
    if (stat.isSymbolicLink()) throw new FileError('link')
    return checkedPath(await realpath(target))
  } catch (error) {
    if (!missingLeaf || !isErrno(error, 'ENOENT')) throw error
    return childPath(await realpath(dirname(target)), basename(target))
  }
}

export class AccessScope {
  private workspace?: string
  private readonly files = new Set<string>()

  get root() {
    return this.workspace
  }

  setRoot(path: string) {
    if (this.workspace && this.workspace !== path)
      throw new FileError('outside')
    this.workspace = path
  }

  grantFile(path: string) {
    this.files.add(path)
  }

  moveGrant(source: string, target: string) {
    if (this.files.delete(source)) this.files.add(target)
  }

  async verify(path: string, scope: 'file' | 'workspace', missingLeaf = false) {
    checkedPath(path)
    if (
      !(this.workspace && pathInside(this.workspace, path)) &&
      !(scope === 'file' && this.files.has(path))
    ) {
      throw new FileError('outside')
    }
    await canonicalChain(path, missingLeaf)
    return path
  }

  async verifyPicker(path: string, missingLeaf = false) {
    checkedPath(path)
    await canonicalChain(path, missingLeaf)
  }
}
