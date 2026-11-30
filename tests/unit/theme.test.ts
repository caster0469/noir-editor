import { undo, undoDepth } from '@codemirror/commands'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { highlightTree } from '@lezer/highlight'
import { describe, expect, test } from 'vitest'
import { themeSamples } from '../fixtures/theme-samples'
import {
  createEditorState,
  editorPreferences,
  preferencesCompartment
} from '../../src/renderer/src/features/editor-state'
import { loadLanguage } from '../../src/renderer/src/features/languages'
import { contrastRatio } from '../../src/renderer/src/theme/contrast'
import { noirHighlightStyle } from '../../src/renderer/src/theme/editor'
import { themes } from '../../src/shared/theme'
import { defaultSettings } from '../../src/shared/constants'
import type { Document } from '../../src/shared/ipc'
import {
  preferencesPatchSchema,
  settingsSchema
} from '../../src/shared/settings'

const preferences = defaultSettings.preferences

function documentOf(name: string, text: string): Document {
  return { name, text, path: name, revision: '', encoding: 'utf8', eol: 'lf' }
}

test('computes WCAG contrast after compositing sRGB layers', () => {
  expect(contrastRatio('#000000', '#FFFFFF')).toBe(21)
  expect(contrastRatio('#ffffff80', '#000000')).toBeCloseTo(5.317, 3)
  expect(contrastRatio('#ffffff', '#00000080', '#ffffff')).toBeCloseTo(4.004, 3)
  expect(contrastRatio('#ffffff', '#ffffff00', '#ffffff00', '#000000')).toBe(21)
  expect(() => contrastRatio('#ffffff', '#00000080')).toThrow('opaque')
})

describe.each(Object.entries(themes))('Noir %s', (_mode, theme) => {
  const { ui, editor, syntax } = theme

  test('meets code, comment and line number contrast on rendered editor surfaces', () => {
    for (const [role, color] of Object.entries(syntax)) {
      expect(
        contrastRatio(color, editor.background),
        role
      ).toBeGreaterThanOrEqual(7)
      expect(
        contrastRatio(color, editor['active-line'], editor.background),
        role
      ).toBeGreaterThanOrEqual(7)
      expect(
        contrastRatio(color, editor.match, editor.background),
        role
      ).toBeGreaterThanOrEqual(4.5)
      for (const surface of [editor.background, editor['active-line']]) {
        expect(
          contrastRatio(color, editor.selection, surface, editor.background),
          role
        ).toBeGreaterThanOrEqual(4.5)
      }
    }
    for (const surface of [editor.background, editor['active-line']]) {
      expect(
        contrastRatio(editor['line-number'], surface, editor.background)
      ).toBeGreaterThanOrEqual(4.5)
    }
  })

  test('meets text, focus, cursor and control contrast on adjacent surfaces', () => {
    for (const surface of [
      ui.background,
      ui.sidebar,
      ui.surface,
      ui.hover,
      ui.selected
    ]) {
      for (const color of [ui.text, ui.secondary]) {
        expect(contrastRatio(color, surface)).toBeGreaterThanOrEqual(4.5)
      }
      for (const color of [ui.control, ui.focus]) {
        expect(contrastRatio(color, surface)).toBeGreaterThanOrEqual(3)
      }
    }
    expect(contrastRatio(ui.muted, ui.sidebar)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(ui.muted, ui.hover)).toBeGreaterThanOrEqual(4.5)
    for (const color of [ui.error, ui.warning, ui.success]) {
      expect(contrastRatio(color, ui.surface)).toBeGreaterThanOrEqual(4.5)
    }
    for (const surface of [
      editor.background,
      editor['active-line'],
      editor.selection
    ]) {
      expect(contrastRatio(editor.cursor, surface)).toBeGreaterThanOrEqual(3)
    }
  })
})

test('older settings receive typography defaults and invalid overrides are rejected', () => {
  const saved = settingsSchema.parse({
    preferences: { theme: 'light', fontFamily: 'Custom Mono', fontSize: 18 }
  })
  expect(saved.preferences).toMatchObject({
    theme: 'light',
    fontFamily: 'Custom Mono',
    fontSize: 18,
    lineHeight: 1.6,
    fontLigatures: false
  })
  expect(preferencesPatchSchema.safeParse({ lineHeight: 0.8 }).success).toBe(
    false
  )
  expect(
    preferencesPatchSchema.safeParse({ fontLigatures: 'true' }).success
  ).toBe(false)
})

test('reconfiguring a document preserves its selection, text and undo history', () => {
  const original = documentOf('main.ts', 'const name = "日本語"')
  let state = createEditorState(original, preferences)
  state = state.update({
    changes: { from: state.doc.length, insert: '\n// 編集' },
    selection: EditorSelection.range(13, 16)
  }).state
  const edited = state
  state = state.update({
    effects: preferencesCompartment.reconfigure(
      editorPreferences({
        ...preferences,
        theme: 'light',
        fontFamily: 'Custom Mono',
        fontSize: 19,
        fontLigatures: true,
        lineHeight: 2
      })
    )
  }).state
  expect(state.facet(EditorView.darkTheme)).toBe(false)
  expect(state.doc).toBe(edited.doc)
  expect(state.selection.eq(edited.selection)).toBe(true)
  expect(undoDepth(state)).toBe(1)
  expect(
    undo({ state, dispatch: (transaction) => (state = transaction.state) })
  ).toBe(true)
  expect(state.doc.toString()).toBe(original.text)
})

test.each(themeSamples)(
  'maps parser tokens for %s to Noir styles',
  async (name, text, roles) => {
    const state = createEditorState(
      documentOf(name, text),
      preferences,
      await loadLanguage(name)
    )
    const segments: { from: number; to: number; classes: string[] }[] = []
    const tree = ensureSyntaxTree(state, state.doc.length, 1000)
    if (!tree) throw new Error(`Unable to parse ${name}`)
    highlightTree(tree, noirHighlightStyle, (from, to, classes) => {
      segments.push({ from, to, classes: classes.split(' ') })
    })
    for (const [token, role] of Object.entries(roles)) {
      const from = text.indexOf(token)
      const to = from + token.length
      const segment = segments.find(
        (entry) => entry.from <= from && to <= entry.to
      )
      expect(segment, token).toBeDefined()
      // Specs later in the highlighter win when the parser assigns multiple tags.
      const color = noirHighlightStyle.specs.findLast((spec) => {
        if (!spec.color) return false
        const tags = Array.isArray(spec.tag) ? spec.tag : [spec.tag]
        return tags.some((tag) => {
          const style = noirHighlightStyle.style([tag])
          return style && segment?.classes.includes(style)
        })
      })?.color
      expect(color, token).toBe(`var(--syntax-${role})`)
    }
  }
)
