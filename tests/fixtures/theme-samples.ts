export const themeSamples = [
  [
    'index.html',
    '<!-- note -->\n<section title="日本語">\n  本文\n</section>',
    {
      section: 'tag',
      title: 'attribute',
      '"日本語"': 'string',
      '<!-- note -->': 'comment'
    }
  ],
  [
    'style.css',
    '/* note */\n.panel {\n  padding: 12px;\n  content: "日本語";\n}',
    {
      panel: 'attribute',
      padding: 'attribute',
      '12': 'constant',
      '"日本語"': 'string',
      '/* note */': 'comment'
    }
  ],
  [
    'index.js',
    'function render(value) {\n  return value + 12;\n}',
    {
      function: 'keyword',
      render: 'function',
      value: 'foreground',
      '+': 'punctuation',
      '12': 'constant'
    }
  ],
  [
    'index.ts',
    '// note\ninterface Panel {\n  title: string\n}\nconst shown = true;',
    {
      '// note': 'comment',
      interface: 'keyword',
      Panel: 'attribute',
      true: 'constant'
    }
  ],
  [
    'index.jsx',
    'const panel = <section title="日本語" />;',
    {
      section: 'tag',
      title: 'attribute',
      '"日本語"': 'string'
    }
  ],
  [
    'index.tsx',
    'const panel: JSX.Element = <Widget title="日本語" />;',
    {
      Element: 'attribute',
      Widget: 'tag',
      title: 'attribute',
      '"日本語"': 'string'
    }
  ],
  [
    'data.json',
    '{\n  "title": "日本語",\n  "count": 12,\n  "active": true\n}',
    {
      '"title"': 'attribute',
      '"日本語"': 'string',
      '12': 'constant',
      true: 'constant'
    }
  ],
  [
    'notes.md',
    '# 見出し\n\n**強調** と [参照](https://example.com) と `code`',
    {
      'https://example.com': 'tag',
      code: 'string'
    }
  ],
  [
    'query.sql',
    "-- note\nSELECT '日本語', 12, TRUE;",
    {
      '-- note': 'comment',
      SELECT: 'keyword',
      "'日本語'": 'string',
      '12': 'constant',
      TRUE: 'constant'
    }
  ],
  [
    'config.yaml',
    '# note\ntitle: "日本語"\ncount: 12',
    {
      '# note': 'comment',
      title: 'attribute',
      '"日本語"': 'string',
      '12': 'foreground'
    }
  ],
  [
    'invalid.html',
    '<article>本文</aside>',
    {
      aside: 'invalid'
    }
  ]
] as const
