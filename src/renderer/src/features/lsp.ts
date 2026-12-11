import type { LspLanguage, LspServerStatus } from '../../../shared/ipc'
import { lspRequest } from '../services/platform'
import { session, setSession } from '../stores/session'

type LspTarget = {
  language: LspLanguage
  languageId: string
}

const tsExtensions: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'typescriptreact',
  '.js': 'javascript',
  '.jsx': 'javascriptreact',
  '.mjs': 'javascript',
  '.cjs': 'javascript'
}

export function lspTargetForPath(path: string): LspTarget | null {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return null
  const ext = path.slice(dot).toLowerCase()
  const languageId = tsExtensions[ext]
  if (!languageId) return null
  return { language: 'typescript', languageId }
}

const versions = new Map<string, number>()
const opened = new Set<string>()
const changeTimers = new Map<string, ReturnType<typeof setTimeout>>()
const startPromises = new Map<LspLanguage, Promise<LspServerStatus>>()

function nextVersion(path: string): number {
  const next = (versions.get(path) ?? 0) + 1
  versions.set(path, next)
  return next
}

function setLanguageStatus(language: LspLanguage, status: LspServerStatus) {
  setSession((state) => ({
    lspStatus: { ...state.lspStatus, [language]: status }
  }))
}

export async function ensureLspServer(
  language: LspLanguage
): Promise<LspServerStatus> {
  const current = session().lspStatus[language]
  if (current?.state === 'ready' || current?.state === 'notInstalled') {
    return current
  }
  const existing = startPromises.get(language)
  if (existing) return existing

  const promise = (async (): Promise<LspServerStatus> => {
    setLanguageStatus(language, { state: 'starting' })
    const result = await lspRequest({ operation: 'start', language })
    if (!result.ok || result.value.type !== 'status') {
      const errorStatus: LspServerStatus = {
        state: 'error',
        message: 'Failed to start language server'
      }
      setLanguageStatus(language, errorStatus)
      return errorStatus
    }
    const status = result.value.value
    setLanguageStatus(language, status)
    return status
  })().finally(() => {
    startPromises.delete(language)
  })

  startPromises.set(language, promise)
  return promise
}

export async function notifyLspOpen(path: string, text: string) {
  const target = lspTargetForPath(path)
  if (!target) return
  const status = await ensureLspServer(target.language)
  if (status.state !== 'ready') return
  const version = nextVersion(path)
  opened.add(path)
  await lspRequest({
    operation: 'didOpen',
    language: target.language,
    path,
    languageId: target.languageId,
    version,
    text
  })
}

export function notifyLspChange(path: string, text: string) {
  const target = lspTargetForPath(path)
  if (!target) return
  const existingTimer = changeTimers.get(path)
  if (existingTimer) clearTimeout(existingTimer)
  const timer = setTimeout(() => {
    changeTimers.delete(path)
    void (async () => {
      if (!opened.has(path)) {
        await notifyLspOpen(path, text)
        return
      }
      const status = session().lspStatus[target.language]
      if (status?.state !== 'ready') return
      const version = nextVersion(path)
      await lspRequest({
        operation: 'didChange',
        language: target.language,
        path,
        version,
        text
      })
    })()
  }, 300)
  changeTimers.set(path, timer)
}

export async function notifyLspSave(path: string, text: string) {
  const target = lspTargetForPath(path)
  if (!target) return
  const existingTimer = changeTimers.get(path)
  if (existingTimer) {
    clearTimeout(existingTimer)
    changeTimers.delete(path)
    if (opened.has(path) && session().lspStatus[target.language]?.state === 'ready') {
      const version = nextVersion(path)
      await lspRequest({
        operation: 'didChange',
        language: target.language,
        path,
        version,
        text
      })
    }
  }
  if (!opened.has(path)) {
    await notifyLspOpen(path, text)
  }
  if (session().lspStatus[target.language]?.state !== 'ready') return
  await lspRequest({
    operation: 'didSave',
    language: target.language,
    path,
    text
  })
}

export async function notifyLspClose(path: string) {
  const existingTimer = changeTimers.get(path)
  if (existingTimer) {
    clearTimeout(existingTimer)
    changeTimers.delete(path)
  }
  const target = lspTargetForPath(path)
  const wasOpened = opened.delete(path)
  versions.delete(path)
  setSession((state) => {
    if (!(path in state.diagnostics)) return state
    const next = { ...state.diagnostics }
    delete next[path]
    return { diagnostics: next }
  })
  if (!target || !wasOpened) return
  if (session().lspStatus[target.language]?.state !== 'ready') return
  await lspRequest({
    operation: 'didClose',
    language: target.language,
    path
  })
}

export async function resetLspWorkspace() {
  for (const timer of changeTimers.values()) clearTimeout(timer)
  changeTimers.clear()
  opened.clear()
  versions.clear()
  startPromises.clear()
  setSession({ diagnostics: {}, lspStatus: {} })
  await lspRequest({ operation: 'stop', language: null })
}
