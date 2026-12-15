import {
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap
} from '@codemirror/autocomplete'
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab
} from '@codemirror/commands'
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit
} from '@codemirror/language'
import {
  highlightSelectionMatches,
  search,
  searchKeymap
} from '@codemirror/search'
import { Compartment, EditorState } from '@codemirror/state'
import type { Extension } from '@codemirror/state'
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection
} from '@codemirror/view'
import type { Document } from '../../../shared/ipc'
import type { Preferences } from '../../../shared/settings'
import { noirHighlighting, noirEditorTheme } from '../theme/editor'
import { filePathFacet, lspEditorExtensions } from './lsp'

export const preferencesCompartment = new Compartment()
export const languageCompartment = new Compartment()
export const phrasesCompartment = new Compartment()
export const filePathCompartment = new Compartment()

const shared = [
  noirEditorTheme,
  noirHighlighting,
  drawSelection(),
  dropCursor(),
  highlightSpecialChars(),
  highlightActiveLine(),
  highlightActiveLineGutter(),
  history(),
  closeBrackets(),
  bracketMatching(),
  indentOnInput(),
  foldGutter(),
  search({ top: true }),
  highlightSelectionMatches(),
  rectangularSelection(),
  EditorState.allowMultipleSelections.of(true),
  lspEditorExtensions(),
  keymap.of([
    ...completionKeymap,
    indentWithTab,
    ...closeBracketsKeymap,
    ...defaultKeymap,
    ...searchKeymap,
    ...historyKeymap,
    ...foldKeymap
  ])
]

export function editorPreferences(settings: Preferences): Extension {
  return [
    EditorState.tabSize.of(settings.tabSize),
    indentUnit.of(' '.repeat(settings.tabSize)),
    settings.lineNumbers ? lineNumbers() : [],
    settings.wrap ? EditorView.lineWrapping : [],
    EditorView.darkTheme.of(settings.theme === 'dark')
  ]
}

export const japanesePhrases = {
  Find: '検索',
  Replace: '置換',
  next: '次へ',
  previous: '前へ',
  all: 'すべて',
  'match case': '大文字と小文字を区別',
  regexp: '正規表現',
  'by word': '単語単位',
  replace: '置換',
  'replace all': 'すべて置換',
  close: '閉じる',
  'Fold line': '行を折りたたむ',
  'Unfold line': '行を展開',
  'folded code': '折りたたまれたコード',
  'replaced $ matches': '$ 件を置換しました',
  'replaced match on line $': '$ 行目を置換しました',
  'current match': '現在の一致',
  'on line': '行',
  'Go to line': '行に移動',
  go: '移動'
}

export function createEditorState(
  document: Document,
  preferences: Preferences,
  language: Extension = [],
  listener: Extension = []
) {
  return EditorState.create({
    doc: document.text,
    extensions: [
      ...shared,
      filePathCompartment.of(filePathFacet.of(document.path)),
      listener,
      preferencesCompartment.of(editorPreferences(preferences)),
      languageCompartment.of(language),
      phrasesCompartment.of(
        EditorState.phrases.of(
          preferences.locale === 'ja' ? japanesePhrases : {}
        )
      )
    ]
  })
}
