import { EditorView } from '@codemirror/view'
import { Channel } from '@tauri-apps/api/core'
import { mockIPC } from '@tauri-apps/api/mocks'
import type { EventName, Events } from '../../src/shared/ipc'

export interface BrowserTestWindow extends Window {
  noirSelectDocument: () => void
  noirTestInvoke: (command: string, args: unknown) => Promise<unknown>
  noirTestEvent: <K extends EventName>(
    name: K,
    payload: Events[K]
  ) => Promise<void>
}

const context = window as unknown as BrowserTestWindow
mockIPC((command, args) => {
  if (
    command === 'subscribe' &&
    args &&
    'events' in args &&
    args.events instanceof Channel
  ) {
    const channel = args.events
    context.noirTestEvent = async (type, payload) =>
      channel.onmessage({ type, payload })
    return
  }
  return context.noirTestInvoke(command, args)
})
context.noirSelectDocument = () => {
  const editor = document.querySelector<HTMLElement>('.cm-editor')
  const view = editor && EditorView.findFromDOM(editor)
  if (!view) throw new Error('An editor must be open')
  view.focus()
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
}
await import('../../src/renderer/src/app/main')
