import { redo, undo } from '@codemirror/commands'
import { setDiagnostics } from '@codemirror/lint'
import type { Diagnostic } from '@codemirror/lint'
import { openSearchPanel } from '@codemirror/search'
import { EditorSelection, EditorState } from '@codemirror/state'
import type { StateEffect, Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { Document, LspDiagnostic } from '../../../shared/ipc'
import type { Preferences } from '../../../shared/settings'
import { session, setSession, patchTab } from '../stores/session'
import { sameContent, syncEndings } from '../stores/tabs'
import {
  createEditorState,
  editorPreferences,
  japanesePhrases,
  languageCompartment,
  phrasesCompartment,
  preferencesCompartment
} from './editor-state'
import { loadLanguage } from './languages'
import { notifyLspChange } from './lsp'

const states = new Map<number, EditorState>()
let view: EditorView | undefined
let displayed: number | null = null
let pendingReveal: { id: number; line: number; column: number } | undefined

function toCodeMirrorDiagnostics(
  doc: Text,
  items: readonly LspDiagnostic[]
): Diagnostic[] {
  const lineCount = doc.lines
  return items.map((item) => {
    const startLine = Math.max(0, Math.min(item.startLine, lineCount - 1))
    const startInfo = doc.line(startLine + 1)
    const from = Math.min(startInfo.from + item.startCharacter, startInfo.to)
    const endLine = Math.max(startLine, Math.min(item.endLine, lineCount - 1))
    const endInfo = doc.line(endLine + 1)
    const to = Math.max(from, Math.min(endInfo.from + item.endCharacter, endInfo.to))
    const severity: Diagnostic['severity'] =
      item.severity === 'information' ? 'info' : item.severity
    return {
      from,
      to,
      severity,
      message: item.message,
      source: item.source ?? undefined
    }
  })
}

export function applyLspDiagnostics(
  path: string,
  items: readonly LspDiagnostic[]
) {
  for (const tab of session().tabs) {
    if (tab.file.path !== path) continue
    const state = states.get(tab.id)
    if (!state) continue
    const spec = setDiagnostics(state, toCodeMirrorDiagnostics(state.doc, items))
    if (displayed === tab.id && view) view.dispatch(spec)
    else states.set(tab.id, state.update(spec).state)
  }
}

function updateCursor(state: EditorState) {
  const position = state.selection.main.head
  const line = state.doc.lineAt(position)
  const column = position - line.from + 1
  const cursor = session().cursor
  if (cursor.line !== line.number || cursor.column !== column)
    setSession({ cursor: { line: line.number, column } })
}

const listener = EditorView.updateListener.of((update) => {
  if (displayed === null) return
  states.set(displayed, update.state)
  const previous = session().tabs.find((tab) => tab.id === displayed)
  if (previous && update.docChanged) {
    notifyLspChange(previous.file.path, update.state.doc.toString())
    const dirty = !sameContent(previous.savedVersion, update.state.doc)
    if (
      previous.endings ||
      dirty !== previous.dirty ||
      previous.lineCount !== update.state.doc.lines
    ) {
      patchTab(previous.id, (tab) => {
        const next = dirty
          ? syncEndings(tab, update.changes, update.startState.doc)
          : { ...tab, eol: tab.file.eol, endings: tab.file.lineEndings }
        return { ...next, dirty, lineCount: update.state.doc.lines }
      })
    }
  }
  updateCursor(update.state)
})

export function addState(id: number, file: Document) {
  let state = createEditorState(
    file,
    session().settings.preferences,
    [],
    listener
  )
  const existing = session().diagnostics[file.path]
  if (existing?.length) {
    state = state.update(
      setDiagnostics(state, toCodeMirrorDiagnostics(state.doc, existing))
    ).state
  }
  states.set(id, state)
  void updateLanguage(id, file.name)
  return state
}

export function activate(id: number | null, focus = true) {
  const prior = displayed
  displayed = id
  if (pendingReveal && pendingReveal.id !== id) pendingReveal = undefined
  setSession({ active: id, showSettings: false })
  const state = id === null ? undefined : states.get(id)
  if (!state) return
  if (view && prior !== id) view.setState(state)
  if (focus) view?.focus()
  updateCursor(state)
}

export function revealLocation(id: number, line: number, column: number) {
  const state = states.get(id)
  if (!state) return
  const clampedLine = Math.max(1, Math.min(line, state.doc.lines))
  const lineInfo = state.doc.line(clampedLine)
  const offset = Math.max(
    lineInfo.from,
    Math.min(lineInfo.from + Math.max(0, column - 1), lineInfo.to)
  )
  if (view && displayed === id) {
    pendingReveal = undefined
    view.dispatch({
      selection: EditorSelection.cursor(offset),
      effects: EditorView.scrollIntoView(offset, { y: 'center' })
    })
    view.focus()
    updateCursor(view.state)
  } else {
    const next = state.update({
      selection: EditorSelection.cursor(offset)
    }).state
    states.set(id, next)
    pendingReveal = { id, line, column }
    if (displayed === id) updateCursor(next)
  }
}

export function mountEditor(parent: HTMLElement, label: string) {
  const state = displayed === null ? undefined : states.get(displayed)
  view = new EditorView({ parent, state: state ?? EditorState.create() })
  view.contentDOM.setAttribute('aria-label', label)
  if (pendingReveal && pendingReveal.id === displayed) {
    const target = pendingReveal
    pendingReveal = undefined
    revealLocation(target.id, target.line, target.column)
  } else if (displayed !== null) {
    view.focus()
  }
  return () => {
    view?.destroy()
    view = undefined
  }
}

export const getState = (id: number) => states.get(id)
export const currentView = () => view
export const removeState = (id: number) => states.delete(id)

export function executeCommand(command: 'undo' | 'redo' | 'find' | 'replace') {
  if (!view || view.composing) return
  if (command === 'undo') undo(view)
  else if (command === 'redo') redo(view)
  else if (openSearchPanel(view) && command === 'replace') {
    view.dom
      .querySelector<HTMLInputElement>('.cm-search input[name="replace"]')
      ?.focus()
  }
}

function applyState(id: number, next: EditorState) {
  states.set(id, next)
  if (displayed === id) {
    view?.setState(next)
    updateCursor(next)
  }
}

export function replaceState(id: number, file: Document) {
  const previous = states.get(id)
  const next = createEditorState(
    file,
    session().settings.preferences,
    [],
    listener
  )
  const adjusted = previous
    ? next.update({
        selection: EditorSelection.cursor(
          Math.min(previous.selection.main.head, next.doc.length)
        )
      }).state
    : next
  applyState(id, adjusted)
  void updateLanguage(id, file.name)
  return adjusted
}

async function updateLanguage(id: number, name: string) {
  try {
    const language = await loadLanguage(name)
    if (session().tabs.find((tab) => tab.id === id)?.file.name !== name) return
    reconfigure(id, [languageCompartment.reconfigure(language)])
  } catch {
    setSession({ error: 'io' })
  }
}

export function renameState(id: number, name: string) {
  void updateLanguage(id, name)
}

function reconfigure(id: number, effects: readonly StateEffect<unknown>[]) {
  const state = states.get(id)
  if (!state) return
  const transaction = state.update({ effects })
  if (displayed === id && view) view.dispatch(transaction)
  else states.set(id, transaction.state)
}

export function applyPreferences(preferences: Preferences) {
  for (const id of states.keys()) {
    reconfigure(id, [
      preferencesCompartment.reconfigure(editorPreferences(preferences)),
      phrasesCompartment.reconfigure(
        EditorState.phrases.of(
          preferences.locale === 'ja' ? japanesePhrases : {}
        )
      )
    ])
  }
  view?.requestMeasure()
}
