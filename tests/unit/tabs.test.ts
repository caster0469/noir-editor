import { EditorState, Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import {
  contentOf,
  sameContent,
  syncEndings
} from '../../src/renderer/src/stores/tabs'
import type { Tab } from '../../src/renderer/src/stores/tabs'

function sample(): Tab {
  const lineEndings = ['crlf', 'lf'] as const
  return {
    id: 1,
    file: {
      name: 'sample.txt',
      path: '/sample.txt',
      revision: 'hash',
      text: 'one\ntwo\nthree',
      encoding: 'utf8-bom',
      eol: 'mixed',
      lineEndings: [...lineEndings]
    },
    dirty: false,
    lineCount: 3,
    eol: 'mixed',
    endings: [...lineEndings],
    savedVersion: Text.of(['one', 'two', 'three'])
  }
}

describe('tab snapshots', () => {
  it('considers an undo back to saved text clean', () => {
    const tab = sample()
    expect(
      sameContent(tab.savedVersion, Text.of(['one', 'two', 'three']))
    ).toBe(true)
    expect(
      sameContent(tab.savedVersion, Text.of(['one', 'two', 'other']))
    ).toBe(false)
  })

  it('tracks mixed endings when lines are inserted and removed', () => {
    const tab = sample()
    const state = EditorState.create({ doc: tab.file.text })
    const transaction = state.update({
      changes: [
        { from: 3, insert: '\nNEW' },
        { from: 7, to: 8 }
      ]
    })
    const updated = syncEndings(
      { ...tab, dirty: true },
      transaction.changes,
      state.doc
    )
    expect(contentOf(updated, transaction.newDoc)).toEqual({
      text: 'one\nNEW\ntwothree',
      encoding: 'utf8-bom',
      eol: 'mixed',
      lineEndings: ['crlf', 'crlf']
    })
    expect(contentOf(tab, state.doc).lineEndings).toEqual(['crlf', 'lf'])
  })
})
