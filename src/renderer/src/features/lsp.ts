import type { Diagnostic } from '@codemirror/lint'
import type { Text } from '@codemirror/state'
import type {
  DiagnosticSeverity,
  LanguageServerKind,
  LspDiagnostic
} from '../../../shared/ipc'
import {
  lspDidChange,
  lspDidClose,
  lspDidOpen,
  lspDidSave
} from '../services/platform'
import { session, setSession } from '../stores/session'

const CHANGE_DEBOUNCE_MS = 300

const pendingChanges = new Map<string, ReturnType<typeof setTimeout>>()

const extensionMap: Record<
  string,
  { language: LanguageServerKind; languageId: string }
> = {
  ts: { language: 'typeScript', languageId: 'typescript' },
  tsx: { language: 'typeScript', languageId: 'typescriptreact' },
  mts: { language: 'typeScript', languageId: 'typescript' },
  cts: { language: 'typeScript', languageId: 'typescript' },
  js: { language: 'typeScript', languageId: 'javascript' },
  jsx: { language: 'typeScript', languageId: 'javascriptreact' },
  mjs: { language: 'typeScript', languageId: 'javascript' },
  cjs: { language: 'typeScript', languageId: 'javascript' }
}

export function lspLanguageForPath(
  path: string
): { language: LanguageServerKind; languageId: string } | null {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return null
  const ext = path.slice(dot + 1).toLowerCase()
  return Object.hasOwn(extensionMap, ext) ? extensionMap[ext]! : null
}

function clearPendingChange(path: string) {
  const timer = pendingChanges.get(path)
  if (timer) {
    clearTimeout(timer)
    pendingChanges.delete(path)
  }
}

export function notifyLspOpen(path: string, text: string) {
  const target = lspLanguageForPath(path)
  if (!target) return
  clearPendingChange(path)
  void lspDidOpen(path, target.languageId, text)
}

export function scheduleLspChange(path: string, text: string) {
  const target = lspLanguageForPath(path)
  if (!target) return
  clearPendingChange(path)
  const timer = setTimeout(() => {
    pendingChanges.delete(path)
    void lspDidChange(path, target.languageId, text)
  }, CHANGE_DEBOUNCE_MS)
  pendingChanges.set(path, timer)
}

export function notifyLspSave(path: string, text: string) {
  const target = lspLanguageForPath(path)
  if (!target) return
  if (pendingChanges.has(path)) {
    clearPendingChange(path)
    void lspDidChange(path, target.languageId, text).then(() =>
      lspDidSave(path, text)
    )
    return
  }
  void lspDidSave(path, text)
}

export function notifyLspClose(path: string) {
  clearPendingChange(path)
  if (lspLanguageForPath(path)) {
    void lspDidClose(path)
  }
  if (Object.hasOwn(session().diagnostics, path)) {
    setSession((state) => {
      const next = { ...state.diagnostics }
      delete next[path]
      return { diagnostics: next }
    })
  }
}

export function clearAllLspDiagnostics() {
  for (const timer of pendingChanges.values()) {
    clearTimeout(timer)
  }
  pendingChanges.clear()
  setSession({ diagnostics: {} })
}

function positionToOffset(doc: Text, line: number, character: number): number {
  const lineNumber = Math.max(1, Math.min(line + 1, doc.lines))
  const lineInfo = doc.line(lineNumber)
  return Math.max(lineInfo.from, Math.min(lineInfo.from + character, lineInfo.to))
}

function mapSeverity(severity: DiagnosticSeverity): Diagnostic['severity'] {
  switch (severity) {
    case 'error':
      return 'error'
    case 'warning':
      return 'warning'
    case 'hint':
      return 'hint'
    default:
      return 'info'
  }
}

export function toCodeMirrorDiagnostics(
  doc: Text,
  diagnostics: LspDiagnostic[]
): Diagnostic[] {
  return diagnostics.map((item) => {
    const from = positionToOffset(
      doc,
      item.range.start.line,
      item.range.start.character
    )
    const rawTo = positionToOffset(
      doc,
      item.range.end.line,
      item.range.end.character
    )
    const to = Math.max(from, rawTo)
    return {
      from,
      to,
      severity: mapSeverity(item.severity),
      message: item.code ? `${item.message} (${item.code})` : item.message,
      source: item.source ?? undefined
    }
  })
}
