import {
  autocompletion,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult
} from '@codemirror/autocomplete'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { lintGutter, type Diagnostic } from '@codemirror/lint'
import {
  Facet,
  type EditorState,
  type Extension,
  type Text
} from '@codemirror/state'
import { EditorView, hoverTooltip, keymap } from '@codemirror/view'
import type {
  DiagnosticSeverity,
  LanguageServerKind,
  LspDiagnostic,
  ManagedServerId
} from '../../../shared/ipc'
import {
  lspCompletion,
  lspDefinition,
  lspDidChange,
  lspDidClose,
  lspDidOpen,
  lspDidSave,
  lspHover
} from '../services/platform'
import { session, setSession } from '../stores/session'

export const filePathFacet = Facet.define<string, string>({
  combine: (values) => values[0] ?? ''
})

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
  cjs: { language: 'typeScript', languageId: 'javascript' },
  py: { language: 'python', languageId: 'python' },
  rs: { language: 'rust', languageId: 'rust' },
  html: { language: 'html', languageId: 'html' },
  htm: { language: 'html', languageId: 'html' },
  css: { language: 'css', languageId: 'css' },
  scss: { language: 'css', languageId: 'scss' },
  json: { language: 'json', languageId: 'json' },
  java: { language: 'java', languageId: 'java' },
  go: { language: 'go', languageId: 'go' }
}

export function lspLanguageForPath(
  path: string
): { language: LanguageServerKind; languageId: string } | null {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return null
  const ext = path.slice(dot + 1).toLowerCase()
  return Object.hasOwn(extensionMap, ext) ? extensionMap[ext]! : null
}

const serverForLanguageMap: Record<LanguageServerKind, ManagedServerId> = {
  typeScript: 'typescript',
  html: 'web',
  css: 'web',
  json: 'web',
  python: 'python',
  rust: 'rust',
  go: 'go',
  java: 'java'
}

export function managedServerForLanguage(
  language: LanguageServerKind
): ManagedServerId {
  return serverForLanguageMap[language]
}

export function isLspActiveForPath(path: string): boolean {
  const target = lspLanguageForPath(path)
  if (!target) return false
  return session().lspStatus[target.language]?.state === 'running'
}

const MAX_SYNTAX_ERRORS = 50

export function collectSyntaxDiagnostics(
  state: EditorState,
  message: string
): LspDiagnostic[] {
  const tree =
    ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state)
  const diagnostics: LspDiagnostic[] = []
  const seen = new Set<string>()
  const cursor = tree.cursor()

  while (cursor.next()) {
    if (!cursor.type.isError) continue
    const from = cursor.from
    const rawTo = Math.max(cursor.from, Math.min(cursor.to, state.doc.length))
    const to =
      rawTo === from && from < state.doc.length
        ? Math.min(state.doc.length, from + 1)
        : rawTo

    const startLine = state.doc.lineAt(from)
    const endLine = state.doc.lineAt(to)
    const startChar = from - startLine.from
    const endChar = to - endLine.from
    const key = `${startLine.number}:${startChar}`
    if (seen.has(key)) continue
    seen.add(key)

    diagnostics.push({
      range: {
        start: { line: startLine.number - 1, character: startChar },
        end: { line: endLine.number - 1, character: endChar }
      },
      severity: 'error',
      message,
      source: 'syntax',
      code: null
    })

    if (diagnostics.length >= MAX_SYNTAX_ERRORS) break
  }

  return diagnostics
}

export async function reopenLspTabsForLanguages(
  languages: readonly LanguageServerKind[]
) {
  const { getState } = await import('./editors')
  const langSet = new Set(languages)
  for (const tab of session().tabs) {
    const target = lspLanguageForPath(tab.file.path)
    if (!target || !langSet.has(target.language)) continue
    const state = getState(tab.id)
    if (!state) continue
    notifyLspOpen(tab.file.path, state.doc.toString())
  }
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

function mapCompletionKind(kind: number | null): string | undefined {
  switch (kind) {
    case 1:
    case 15:
    case 17:
    case 19:
      return 'text'
    case 2:
      return 'method'
    case 3:
      return 'function'
    case 4:
    case 7:
    case 22:
      return 'class'
    case 5:
    case 10:
      return 'property'
    case 6:
    case 18:
      return 'variable'
    case 8:
      return 'interface'
    case 9:
      return 'namespace'
    case 11:
    case 12:
    case 16:
    case 21:
      return 'constant'
    case 13:
    case 20:
      return 'enum'
    case 14:
    case 24:
      return 'keyword'
    case 23:
    case 25:
      return 'type'
    default:
      return undefined
  }
}

async function flushPendingChange(
  path: string,
  languageId: string,
  text: string
) {
  if (!pendingChanges.has(path)) return
  clearPendingChange(path)
  await lspDidChange(path, languageId, text)
}

export async function lspCompletionSource(
  context: CompletionContext
): Promise<CompletionResult | null> {
  const path = context.state.facet(filePathFacet)
  if (!path) return null
  const target = lspLanguageForPath(path)
  if (!target) return null

  const word = context.matchBefore(/[\w$]+/)
  const afterDot = context.matchBefore(/\./)
  if (!context.explicit && !word && !afterDot) return null

  try {
    await flushPendingChange(
      path,
      target.languageId,
      context.state.doc.toString()
    )
    const lineInfo = context.state.doc.lineAt(context.pos)
    const line = lineInfo.number - 1
    const character = context.pos - lineInfo.from
    const result = await lspCompletion(path, line, character)
    if (!result.ok || result.value.length === 0) return null

    const options: Completion[] = result.value.map((item) => ({
      label: item.label,
      type: mapCompletionKind(item.kind),
      detail: item.detail ?? undefined,
      info: item.documentation ?? undefined,
      apply: item.insertText ?? item.label
    }))

    return {
      from: word ? word.from : context.pos,
      options,
      validFor: /^[\w$]*$/
    }
  } catch {
    return null
  }
}

const dotTriggerCompletion = EditorView.updateListener.of((update) => {
  if (!update.docChanged) return
  if (!update.transactions.some((tr) => tr.isUserEvent('input.type'))) return
  const path = update.state.facet(filePathFacet)
  if (!path || !lspLanguageForPath(path)) return
  const head = update.state.selection.main.head
  if (head === 0) return
  if (update.state.doc.sliceString(head - 1, head) === '.') {
    queueMicrotask(() => {
      startCompletion(update.view)
    })
  }
})

function appendHoverBlock(
  container: HTMLElement,
  text: string,
  isCode: boolean
) {
  const trimmed = text.trim()
  if (!trimmed) return
  if (isCode) {
    const pre = document.createElement('pre')
    pre.className = 'cm-lsp-hover-code'
    const code = document.createElement('code')
    code.textContent = trimmed
    pre.appendChild(code)
    container.appendChild(pre)
    return
  }
  const block = document.createElement('div')
  block.className = 'cm-lsp-hover-doc'
  block.textContent = trimmed
  container.appendChild(block)
}

function renderHoverContents(container: HTMLElement, contents: string) {
  const lines = contents.split(/\r?\n/)
  let buffer: string[] = []
  let inCode = false

  for (const line of lines) {
    if (line.trimStart().startsWith('```')) {
      appendHoverBlock(container, buffer.join('\n'), inCode)
      buffer = []
      inCode = !inCode
      continue
    }
    buffer.push(line)
  }

  appendHoverBlock(container, buffer.join('\n'), inCode)
}

const lspHoverTooltip = hoverTooltip(
  async (view, pos) => {
    const path = view.state.facet(filePathFacet)
    if (!path) return null
    const target = lspLanguageForPath(path)
    if (!target) return null

    try {
      await flushPendingChange(
        path,
        target.languageId,
        view.state.doc.toString()
      )
      const lineInfo = view.state.doc.lineAt(pos)
      const line = lineInfo.number - 1
      const character = pos - lineInfo.from
      const result = await lspHover(path, line, character)
      if (!result.ok || !result.value || !result.value.contents.trim()) {
        return null
      }

      const hover = result.value
      let from = pos
      let to = pos
      if (hover.range) {
        from = positionToOffset(
          view.state.doc,
          hover.range.start.line,
          hover.range.start.character
        )
        to = Math.max(
          from,
          positionToOffset(
            view.state.doc,
            hover.range.end.line,
            hover.range.end.character
          )
        )
      } else {
        const word = view.state.wordAt(pos)
        if (word) {
          from = word.from
          to = word.to
        }
      }

      return {
        pos: from,
        end: to,
        above: true,
        create() {
          const dom = document.createElement('div')
          dom.className = 'cm-lsp-hover'
          renderHoverContents(dom, hover.contents)
          return { dom }
        }
      }
    } catch {
      return null
    }
  },
  { hideOnChange: true }
)

async function goToDefinitionAt(view: EditorView, pos: number) {
  const path = view.state.facet(filePathFacet)
  if (!path) return
  const target = lspLanguageForPath(path)
  if (!target) return

  try {
    await flushPendingChange(
      path,
      target.languageId,
      view.state.doc.toString()
    )
    const lineInfo = view.state.doc.lineAt(pos)
    const line = lineInfo.number - 1
    const character = pos - lineInfo.from
    const result = await lspDefinition(path, line, character)
    if (!result.ok || !result.value) return
    const location = result.value
    const { openPathAt, run } = await import('./actions')
    await run(() => openPathAt(location.path, location.line, location.column))
  } catch {
    // Skip quietly when LSP is unavailable
  }
}

const isMacPlatform =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform)

const definitionKeymap = keymap.of([
  {
    key: 'F12',
    run: (view) => {
      const path = view.state.facet(filePathFacet)
      if (!path || !lspLanguageForPath(path)) return false
      void goToDefinitionAt(view, view.state.selection.main.head)
      return true
    }
  }
])

const definitionClickHandler = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0 || event.altKey || event.shiftKey) return false
    const modifier = isMacPlatform
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey
    if (!modifier) return false

    const path = view.state.facet(filePathFacet)
    if (!path || !lspLanguageForPath(path)) return false

    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
    if (pos === null) return false

    event.preventDefault()
    void goToDefinitionAt(view, pos)
    return true
  }
})

export function countDiagnostics(
  items: readonly LspDiagnostic[] | undefined
): { errors: number; warnings: number } {
  let errors = 0
  let warnings = 0
  if (!items) return { errors, warnings }
  for (const item of items) {
    if (item.severity === 'error') errors++
    else if (item.severity === 'warning') warnings++
  }
  return { errors, warnings }
}

export function lspEditorExtensions(): Extension {
  return [
    lintGutter(),
    autocompletion({
      override: [lspCompletionSource],
      activateOnTyping: true
    }),
    dotTriggerCompletion,
    lspHoverTooltip,
    definitionKeymap,
    definitionClickHandler
  ]
}
