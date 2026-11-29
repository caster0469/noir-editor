import type { ErrorCode, NoirAPI, Result } from '../../../shared/ipc'

declare global {
  interface Window {
    noir: NoirAPI
  }
}

export class ClientError extends Error {
  constructor(readonly code: ErrorCode) {
    super(code)
  }
}

export async function unwrap<T>(answer: Promise<Result<T>>): Promise<T> {
  const result = await answer.catch(() => {
    throw new ClientError('io')
  })
  if (!result.ok) throw new ClientError(result.error)
  return result.value
}

export const clientError = (error: unknown): ErrorCode =>
  error instanceof ClientError ? error.code : 'io'

export function within(parent: string, path: string) {
  return (
    path === parent ||
    path.startsWith(
      parent.endsWith('/') || parent.endsWith('\\')
        ? parent
        : parent +
            (parent.includes('\\') && !parent.startsWith('/') ? '\\' : '/')
    )
  )
}
