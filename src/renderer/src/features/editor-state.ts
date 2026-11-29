import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab
} from '@codemirror/commands'
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting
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

export const preferencesCompartment = new Compartment()
export const languageCompartment = new Compartment()
export const phrasesCompartment = new Compartment()

const theme = EditorView.theme({
  '&': {
    height: '100%',
    color: 'var(--text)',
    backgroundColor: 'var(--background)'
  },
  '.cm-scroller': {
    fontFamily: 'var(--editor-font)',
    fontSize: 'var(--editor-size)',
    lineHeight: '1.6'
  },
  '.cm-content': { padding: '16px 0', caretColor: 'var(--text)' },
  '.cm-line': { padding: '0 8px' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
  '.cm-gutters': {
    backgroundColor: 'var(--background)',
    color: 'var(--muted)',
    border: 'none'
  },
  '.cm-lineNumbers .cm-gutterElement': { paddingLeft: '12px' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--surface)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection':
    { backgroundColor: 'var(--selected)' },
  '.cm-panels': {
    backgroundColor: 'var(--sidebar)',
    color: 'var(--text)',
    borderColor: 'var(--border)'
  },
  '.cm-panels input, .cm-panels button': {
    background: 'var(--surface)',
    color: 'var(--text)',
    border: '1px solid var(--border)'
  },
  '.cm-panels input[type=checkbox]': { accentColor: 'var(--secondary)' },
  '.cm-button': { backgroundImage: 'none' },
  '.cm-searchMatch': {
    backgroundColor: 'var(--selected)',
    borderBottom: '1px solid var(--muted)'
  },
  '.cm-searchMatch-selected': { outline: '1px solid var(--text)' },
  '.cm-foldPlaceholder': {
    color: 'var(--secondary)',
    background: 'var(--surface)',
    borderColor: 'var(--border)'
  },
  '.cm-tooltip': {
    color: 'var(--text)',
    background: 'var(--sidebar)',
    borderColor: 'var(--border)'
  }
})

const shared = [
  theme,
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
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  keymap.of([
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
