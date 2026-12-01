import type { Preferences } from '../../../shared/settings'
import { themes } from '../../../shared/theme'

export const editorFontFamily = (preferences: Preferences) =>
  `"${preferences.fontFamily}", "Cascadia Mono", Consolas, "Noto Sans Mono CJK JP", "Noto Sans CJK JP", ui-monospace, monospace`

export function applyTheme(root: HTMLElement, preferences: Preferences) {
  const theme = themes[preferences.theme]
  root.dataset.theme = theme.mode
  for (const [prefix, colors] of [
    ['', theme.ui],
    ['editor-', theme.editor],
    ['syntax-', theme.syntax]
  ] as const) {
    for (const [key, value] of Object.entries(colors)) {
      root.style.setProperty(`--${prefix}${key}`, value)
    }
  }

  const typography = theme.typography
  root.style.setProperty('--editor-font', editorFontFamily(preferences))
  root.style.setProperty('--editor-size', `${preferences.fontSize}px`)
  root.style.setProperty('--editor-line-height', String(preferences.lineHeight))
  root.style.setProperty('--editor-weight', String(typography.fontWeight))
  root.style.setProperty(
    '--editor-letter-spacing',
    `${typography.letterSpacing}px`
  )
  root.style.setProperty('--editor-cursor-width', `${typography.cursorWidth}px`)
  root.style.setProperty(
    '--editor-ligatures',
    preferences.fontLigatures ? 'common-ligatures contextual' : 'none'
  )
}
