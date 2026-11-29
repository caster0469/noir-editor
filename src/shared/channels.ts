import type { EventName, Operation } from './ipc'

export const eventNames: readonly EventName[] = [
  'settingsChanged',
  'filesChanged',
  'watchFailed',
  'command',
  'closeRequested'
]
export const channel = (name: Operation | EventName) => `noir:${name}`
