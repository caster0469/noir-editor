import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    root: resolve('src/renderer'),
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'noir-content-security-policy',
        transformIndexHtml(html, context) {
          const dev = Boolean(context.server)
          const policy = [
            "default-src 'none'",
            dev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            dev
              ? "connect-src 'self' ws://localhost:* ws://127.0.0.1:*"
              : "connect-src 'none'",
            "img-src 'self' data:",
            "font-src 'self'",
            "base-uri 'none'",
            "form-action 'none'",
            "frame-src 'none'",
            "object-src 'none'"
          ].join('; ')
          return html.replace('%NOIR_CSP%', policy)
        }
      }
    ],
    build: {
      minify: 'esbuild',
      rollupOptions: { input: resolve('src/renderer/index.html') }
    }
  }
})
