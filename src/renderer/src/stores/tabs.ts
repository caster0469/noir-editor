import type { ChangeSet, Text } from '@codemirror/state'
import type { Document, ErrorCode, TextContent } from '../../../shared/ipc'

export type Tab = {
  id: number
  file: Document
  eol: TextContent['eol']
  endings?: TextContent['lineEndings']
  lineCount: number
  savedVersion: Text
  dirty: boolean
  status?: 'changed' | ErrorCode
}

export function syncEndings(tab: Tab, changes: ChangeSet, before: Text): Tab {
  if (!tab.endings) return tab
  const defaultEnding = tab.endings[0] ?? 'lf'
  const endings: NonNullable<TextContent['lineEndings']> = []
  let previous = 0
  changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    const index = before.lineAt(from).number - 1
    const removed = before.lineAt(to).number - 1 - index
    for (let i = previous; i < index; i++)
      endings.push(tab.endings?.[i] ?? defaultEnding)
    for (let i = 0; i < inserted.lines - 1; i++) {
      endings.push(
        (i < removed ? tab.endings?.[index + i] : undefined) ?? defaultEnding
      )
    }
    previous = index + removed
  })
  for (let i = previous; i < tab.endings.length; i++)
    endings.push(tab.endings[i] ?? defaultEnding)
  return { ...tab, endings }
}

export function contentOf(tab: Tab, doc: Text): TextContent {
  if (!tab.dirty) {
    const { encoding, eol, lineEndings } = tab.file
    return { text: doc.toString(), encoding, eol, lineEndings }
  }
  const eol = doc.lines === 1 ? 'none' : tab.eol === 'none' ? 'lf' : tab.eol
  return {
    text: doc.toString(),
    encoding: tab.file.encoding,
    eol,
    lineEndings: eol === 'mixed' ? tab.endings : undefined
  }
}

export const sameContent = (before: Text, after: Text) =>
  before === after || before.eq(after)
