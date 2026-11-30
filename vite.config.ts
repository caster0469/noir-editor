import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig(({ mode }) => ({
  root: fileURLToPath(new URL('./src/renderer', import.meta.url)),
  clearScreen: false,
  plugins: [react(), tailwindcss()],
  optimizeDeps: {
    include: mode === 'test' ? ['@tauri-apps/api/mocks'] : []
  },
  server: {
    host: 'localhost',
    port: mode === 'test' ? 1421 : 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] }
  },
  build: {
    outDir: '../../dist',
    emptyOutDir: true
  }
}))
