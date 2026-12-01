import type { ITheme } from '@xterm/xterm'
import type { Preferences } from '../../../shared/settings'
import { themes } from '../../../shared/theme'
import { editorFontFamily } from '../theme/css'

export const terminalLimit = 8
export const terminalChunk = 8192
export const terminalInputLimit = 64 * 1024

export function terminalOptions(preferences: Preferences) {
  const { terminal, typography } = themes[preferences.theme]
  const { ansi, selection, background, foreground, cursor } = terminal
  const theme: ITheme = {
    background,
    foreground,
    cursor,
    selectionBackground: selection,
    ...ansi
  }
  return {
    theme,
    fontFamily: editorFontFamily(preferences),
    fontSize: preferences.fontSize,
    lineHeight: preferences.lineHeight,
    fontWeight: typography.fontWeight,
    letterSpacing: typography.letterSpacing
  }
}
