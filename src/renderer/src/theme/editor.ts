import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'

export const noirHighlightStyle = HighlightStyle.define([
  { tag: [t.name, t.content, t.self], color: 'var(--syntax-foreground)' },
  { tag: [t.keyword, t.meta, t.macroName], color: 'var(--syntax-keyword)' },
  { tag: [t.literal, t.escape, t.monospace], color: 'var(--syntax-string)' },
  { tag: [t.tagName, t.angleBracket], color: 'var(--syntax-tag)' },
  {
    tag: [t.propertyName, t.typeName, t.className, t.namespace, t.labelName],
    color: 'var(--syntax-attribute)'
  },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName)],
    color: 'var(--syntax-function)'
  },
  {
    tag: [t.number, t.bool, t.null, t.atom, t.color, t.constant(t.name)],
    color: 'var(--syntax-constant)'
  },
  {
    tag: [t.comment, t.docString, t.quote],
    color: 'var(--syntax-comment)'
  },
  {
    tag: [t.operator, t.punctuation, t.unit, t.processingInstruction],
    color: 'var(--syntax-punctuation)'
  },
  { tag: [t.heading, t.strong], fontWeight: 'bold' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  {
    tag: [t.link, t.url],
    color: 'var(--syntax-tag)',
    textDecoration: 'underline'
  },
  {
    tag: t.invalid,
    color: 'var(--syntax-invalid)',
    textDecoration: 'underline wavy',
    textUnderlineOffset: '0.16em'
  }
])

export const noirHighlighting = syntaxHighlighting(noirHighlightStyle)

export const noirEditorTheme = EditorView.theme({
  '&': {
    height: '100%',
    color: 'var(--syntax-foreground)',
    backgroundColor: 'var(--editor-background)'
  },
  '&.cm-focused': { outline: 'none' },
  // Draw the focus ring over the scroller and gutters, which fill the editor.
  '&.cm-focused::after': {
    content: '""',
    position: 'absolute',
    inset: '0',
    zIndex: '1',
    pointerEvents: 'none',
    outline: '2px solid var(--focus)',
    outlineOffset: '-2px'
  },
  '.cm-scroller': {
    fontFamily: 'var(--editor-font)',
    fontSize: 'var(--editor-size)',
    lineHeight: 'var(--editor-line-height)',
    fontWeight: 'var(--editor-weight)',
    letterSpacing: 'var(--editor-letter-spacing)',
    fontVariantLigatures: 'var(--editor-ligatures)'
  },
  '.cm-content': { padding: '16px 0', caretColor: 'var(--editor-cursor)' },
  '.cm-line': { padding: '0 8px' },
  '.cm-cursor, .cm-dropCursor': {
    borderLeft: 'var(--editor-cursor-width) solid var(--editor-cursor)',
    marginLeft: 'calc(var(--editor-cursor-width) / -2)'
  },
  '.cm-gutters': {
    backgroundColor: 'var(--editor-background)',
    color: 'var(--editor-line-number)',
    border: 'none'
  },
  '.cm-lineNumbers .cm-gutterElement': { paddingLeft: '12px' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--editor-active-line)' },
  '.cm-activeLine': { backgroundColor: 'transparent', position: 'relative' },
  // CodeMirror draws the selection at z-index -1 inside the scroller.
  '.cm-activeLine::before': {
    content: '""',
    position: 'absolute',
    inset: '0',
    zIndex: '-2',
    pointerEvents: 'none',
    backgroundColor: 'var(--editor-active-line)'
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-line::selection, .cm-line ::selection':
    { backgroundColor: 'var(--editor-selection)' },
  '.cm-panels': {
    backgroundColor: 'var(--sidebar)',
    color: 'var(--text)',
    borderColor: 'var(--border)'
  },
  '.cm-panels input, .cm-panels button:not([name=close])': {
    background: 'var(--surface)',
    color: 'var(--text)',
    border: '1px solid var(--control)'
  },
  '.cm-panels input[type=checkbox]': { accentColor: 'var(--control)' },
  '.cm-panels .cm-button:active': { backgroundImage: 'none' },
  '.cm-searchMatch': {
    backgroundColor: 'var(--editor-match)',
    borderBottom: '1px solid var(--editor-line-number)'
  },
  '.cm-searchMatch-selected': { outline: '1px solid var(--focus)' },
  '.cm-selectionMatch': {
    backgroundColor: 'transparent',
    textDecoration: 'underline',
    textDecorationColor: 'var(--editor-line-number)'
  },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'transparent',
    outline: '1px solid var(--editor-line-number)'
  },
  '&.cm-focused .cm-nonmatchingBracket': {
    backgroundColor: 'transparent',
    textDecoration: 'underline wavy var(--syntax-invalid)',
    textUnderlineOffset: '0.16em'
  },
  '.cm-specialChar': { color: 'var(--syntax-invalid)' },
  '.cm-foldPlaceholder': {
    color: 'var(--secondary)',
    background: 'var(--surface)',
    borderColor: 'var(--control)'
  },
  '.cm-tooltip': {
    color: 'var(--text)',
    background: 'var(--sidebar)',
    borderColor: 'var(--border)'
  }
})
