import { editorTypography } from './constants'
import type { Preferences } from './settings'

type RGB = `#${string}`
type ThemeMode = Preferences['theme']

export type NoirTheme = {
  version: 1
  mode: ThemeMode
  ui: Record<
    | 'background'
    | 'sidebar'
    | 'surface'
    | 'hover'
    | 'selected'
    | 'border'
    | 'text'
    | 'secondary'
    | 'muted'
    | 'control'
    | 'focus'
    | 'success'
    | 'warning'
    | 'error'
    | 'dialog-backdrop',
    RGB
  >
  editor: Record<
    | 'background'
    | 'active-line'
    | 'selection'
    | 'cursor'
    | 'line-number'
    | 'match',
    RGB
  >
  syntax: Record<
    | 'foreground'
    | 'keyword'
    | 'string'
    | 'tag'
    | 'attribute'
    | 'function'
    | 'constant'
    | 'comment'
    | 'punctuation'
    | 'invalid',
    RGB
  >
  terminal: {
    foreground: RGB
    background: RGB
    cursor: RGB
    selection: RGB
    ansi: Record<
      | 'black'
      | 'red'
      | 'green'
      | 'yellow'
      | 'blue'
      | 'magenta'
      | 'cyan'
      | 'white',
      RGB
    >
  }
  typography: typeof editorTypography
}

export const themes: Record<ThemeMode, NoirTheme> = {
  dark: {
    version: 1,
    mode: 'dark',
    ui: {
      background: '#141414',
      sidebar: '#191919',
      surface: '#202020',
      hover: '#292929',
      selected: '#333333',
      border: '#343434',
      text: '#D8DEE5',
      secondary: '#AAAAAA',
      muted: '#969696',
      control: '#858585',
      focus: '#A0A0A0',
      success: '#A6C4AA',
      warning: '#DEC19C',
      error: '#E6A0A0',
      'dialog-backdrop': '#00000077'
    },
    editor: {
      background: '#141414',
      'active-line': '#202020',
      selection: '#30343C',
      cursor: '#E5E5E5',
      'line-number': '#969696',
      match: '#262626'
    },
    syntax: {
      foreground: '#D8DEE5',
      keyword: '#C6B4DF',
      string: '#C9CF9D',
      tag: '#9DBDE3',
      attribute: '#DEC19C',
      function: '#9BCDC4',
      constant: '#E3B29F',
      comment: '#AAAAAA',
      punctuation: '#B7B7B7',
      invalid: '#E6A0A0'
    },
    terminal: {
      foreground: '#D8DEE5',
      background: '#141414',
      cursor: '#E5E5E5',
      selection: '#30343C',
      ansi: {
        black: '#858585',
        red: '#E6A0A0',
        green: '#A6C4AA',
        yellow: '#DEC19C',
        blue: '#9DBDE3',
        magenta: '#C6B4DF',
        cyan: '#9BCDC4',
        white: '#D8DEE5'
      }
    },
    typography: editorTypography
  },
  light: {
    version: 1,
    mode: 'light',
    ui: {
      background: '#F7F7F5',
      sidebar: '#EFEFEC',
      surface: '#E8E8E5',
      hover: '#E1E1DE',
      selected: '#D8D8D4',
      border: '#CBCBC7',
      text: '#24282D',
      secondary: '#484B50',
      muted: '#565A60',
      control: '#686B70',
      focus: '#596471',
      success: '#325942',
      warning: '#62420E',
      error: '#862F37',
      'dialog-backdrop': '#00000077'
    },
    editor: {
      background: '#F7F7F5',
      'active-line': '#EDEDEA',
      selection: '#D3DEEB',
      cursor: '#24282D',
      'line-number': '#565A60',
      match: '#E6E6E3'
    },
    syntax: {
      foreground: '#24282D',
      keyword: '#513C66',
      string: '#424C25',
      tag: '#284B70',
      attribute: '#633F1D',
      function: '#214E49',
      constant: '#703D31',
      comment: '#4A4D52',
      punctuation: '#484B50',
      invalid: '#862F37'
    },
    terminal: {
      foreground: '#24282D',
      background: '#F7F7F5',
      cursor: '#24282D',
      selection: '#D3DEEB',
      ansi: {
        black: '#24282D',
        red: '#862F37',
        green: '#325942',
        yellow: '#62420E',
        blue: '#284B70',
        magenta: '#513C66',
        cyan: '#214E49',
        white: '#565A60'
      }
    },
    typography: editorTypography
  }
}
