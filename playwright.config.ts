import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 45000,
  workers: 1,
  use: { launchOptions: { executablePath: process.env.NOIR_BROWSER_PATH } },
  webServer: {
    command: 'pnpm dev:frontend --mode test',
    url: 'http://localhost:1421/',
    timeout: 20000
  }
})
