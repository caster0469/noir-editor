import type { Settings } from './settings'

export const maxFileBytes = 8 * 1024 * 1024

export const defaultSettings: Settings = {
  preferences: {
    theme: 'dark',
    locale: 'en',
    fontFamily: 'JetBrains Mono',
    fontSize: 14,
    tabSize: 2,
    wrap: false,
    lineNumbers: true,
    showDotfiles: false
  },
  recent: []
}
