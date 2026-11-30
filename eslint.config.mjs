import js from '@eslint/js'
import hooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      'out/**',
      'dist/**',
      'test-results/**',
      'playwright-report/**',
      'src-tauri/target/**',
      'src-tauri/gen/**'
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': hooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            'electron',
            'fs',
            'fs/promises',
            'path',
            'child_process',
            'process'
          ],
          patterns: ['node:*', '**/main/**', '**/preload/**']
        }
      ]
    }
  }
)
