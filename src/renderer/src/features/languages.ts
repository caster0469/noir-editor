import type { Extension } from '@codemirror/state'

const loaders = {
  HTML: () => import('@codemirror/lang-html').then(({ html }) => html()),
  CSS: () => import('@codemirror/lang-css').then(({ css }) => css()),
  JavaScript: () =>
    import('@codemirror/lang-javascript').then(({ javascript }) =>
      javascript()
    ),
  TypeScript: () =>
    import('@codemirror/lang-javascript').then(({ javascript }) =>
      javascript({ typescript: true })
    ),
  JSX: () =>
    import('@codemirror/lang-javascript').then(({ javascript }) =>
      javascript({ jsx: true })
    ),
  TSX: () =>
    import('@codemirror/lang-javascript').then(({ javascript }) =>
      javascript({ jsx: true, typescript: true })
    ),
  JSON: () => import('@codemirror/lang-json').then(({ json }) => json()),
  Markdown: () =>
    import('@codemirror/lang-markdown').then(({ markdown }) => markdown()),
  SQL: () => import('@codemirror/lang-sql').then(({ sql }) => sql()),
  YAML: () => import('@codemirror/lang-yaml').then(({ yaml }) => yaml()),
  Python: () => import('@codemirror/lang-python').then(({ python }) => python()),
  Rust: () => import('@codemirror/lang-rust').then(({ rust }) => rust()),
  Java: () => import('@codemirror/lang-java').then(({ java }) => java())
}
const extensions: Record<string, keyof typeof loaders> = {
  html: 'HTML',
  htm: 'HTML',
  css: 'CSS',
  scss: 'CSS',
  js: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  ts: 'TypeScript',
  mts: 'TypeScript',
  cts: 'TypeScript',
  jsx: 'JSX',
  tsx: 'TSX',
  json: 'JSON',
  md: 'Markdown',
  markdown: 'Markdown',
  sql: 'SQL',
  yaml: 'YAML',
  yml: 'YAML',
  py: 'Python',
  rs: 'Rust',
  java: 'Java'
}

export function languageOf(name: string) {
  const extension = name.includes('.')
    ? name.split('.').at(-1)?.toLowerCase()
    : ''
  return extension && Object.hasOwn(extensions, extension)
    ? extensions[extension]
    : undefined
}

const loaded = new Map<keyof typeof loaders, Promise<Extension>>()
export function loadLanguage(name: string): Promise<Extension> {
  const language = languageOf(name)
  if (!language) return Promise.resolve([])
  const previous = loaded.get(language)
  if (previous) return previous
  const next = loaders[language]().catch((error: unknown) => {
    loaded.delete(language)
    throw error
  })
  loaded.set(language, next)
  return next
}
