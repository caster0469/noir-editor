import type { Settings } from './settings'

export const maxFileBytes = 8 * 1024 * 1024

export const editorTypography = {
  fontFamily: 'JetBrains Mono',
  fontSize: 14,
  lineHeight: 1.6,
  fontLigatures: false,
  fontWeight: 400,
  letterSpacing: 0,
  cursorWidth: 2
}

export const defaultSettings: Settings = {
  preferences: {
    theme: 'dark',
    locale: 'en',
    fontFamily: editorTypography.fontFamily,
    fontSize: editorTypography.fontSize,
    lineHeight: editorTypography.lineHeight,
    fontLigatures: editorTypography.fontLigatures,
    tabSize: 2,
    wrap: false,
    lineNumbers: true,
    minimap: true,
    showDotfiles: false,
    formatOnSave: false,
    autoSave: false,
    restoreSession: true
  },
  recent: []
}
