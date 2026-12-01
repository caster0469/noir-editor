import { Channel } from '@tauri-apps/api/core'
import { mockIPC } from '@tauri-apps/api/mocks'
import type { EventName, Events } from '../../src/shared/ipc'

export interface BrowserTestWindow extends Window {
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
await import('../../src/renderer/src/app/main')
