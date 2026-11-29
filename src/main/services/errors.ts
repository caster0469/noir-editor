import type { ErrorCode } from '../../shared/ipc'

export class FileError extends Error {
  constructor(readonly code: ErrorCode) {
    super(code)
  }
}

export function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

export function errorCode(error: unknown): ErrorCode {
  if (error instanceof FileError) return error.code
  if (isErrno(error, 'ENOENT') || isErrno(error, 'ENOTDIR')) return 'missing'
  if (isErrno(error, 'EEXIST') || isErrno(error, 'ENOTEMPTY')) return 'exists'
  if (
    ['EACCES', 'EPERM', 'EROFS', 'EBUSY'].some((code) => isErrno(error, code))
  )
    return 'access'
  if (isErrno(error, 'ELOOP')) return 'link'
  return 'io'
}

export class SerialQueue {
  private tail: Promise<void> = Promise.resolve()
  run<T>(action: () => Promise<T>): Promise<T> {
    const next = this.tail.then(action)
    this.tail = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }
}
