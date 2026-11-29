import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import type { NoirAPI } from '../../src/shared/ipc'

let app: ElectronApplication
let fixture: string
let project: string
let file: string
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'

async function ready(page: Page) {
  await expect(page.getByRole('heading', { name: 'Noir' })).toBeVisible()
  return page
}

async function pickFolder(page: Page) {
  await app.evaluate(({ dialog }, project) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [project]
    })
  }, project)
  await page
    .getByRole('main')
    .getByRole('button', { name: 'Open Folder' })
    .click()
  await expect(
    page.getByRole('button', { name: 'main.ts', exact: true })
  ).toBeVisible()
}

async function edit(page: Page, text: string) {
  await page.locator('.cm-content').click()
  await page.keyboard.press(`${modifier}+a`)
  await page.keyboard.insertText(text)
  await expect(page.locator('.cm-content')).toHaveText(text)
}

test.beforeEach(async () => {
  fixture = await realpath(await mkdtemp(join(tmpdir(), 'noir-e2e-')))
  project = join(fixture, 'sample')
  file = join(project, 'main.ts')
  await mkdir(project)
  await writeFile(file, '\uFEFFexport const initial = 1;\r\n')
  await writeFile(join(project, 'notes.md'), '# Hello')
  await writeFile(join(project, '.hidden'), 'hidden')
  app = await electron.launch({
    args: ['.', `--user-data-dir=${join(fixture, 'profile')}`, '--lang=en-US'],
    chromiumSandbox: process.env.NOIR_E2E_NO_SANDBOX !== '1'
  })
})

test.afterEach(async () => {
  if (app) {
    await app
      .evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) window.destroy()
      })
      .catch(() => undefined)
    await app.close()
  }
  if (fixture) await rm(fixture, { recursive: true, force: true })
})

test('opens a project and preserves edits, selection and undo across tabs', async () => {
  const page = await ready(await app.firstWindow())
  await pickFolder(page)
  await page.getByRole('button', { name: 'main.ts', exact: true }).click()
  await expect(page.locator('.statusbar')).toContainText('UTF-8 BOM')
  await expect(page.locator('.statusbar')).toContainText('CRLF')
  await edit(page, 'export const changed = 2;')
  await page
    .getByRole('complementary')
    .getByRole('button', { name: 'notes.md', exact: true })
    .click()
  await page.locator('.select-tab').filter({ hasText: 'main.ts' }).click()
  await expect(page.locator('.cm-content')).toHaveText(
    'export const changed = 2;'
  )
  await page.keyboard.press(`${modifier}+z`)
  await expect(page.locator('.cm-content')).toContainText(
    'export const initial = 1;'
  )
  await expect(page.locator('.statusbar')).toContainText('Saved')
  await edit(page, 'export const changed = 2;')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.press(`${modifier}+s`)
  await expect
    .poll(() => readFile(file, 'utf8'))
    .toBe('\uFEFFexport const changed = 2;\r\n')
  await expect(page.locator('.statusbar')).toContainText('Saved')
  await page.keyboard.press(`${modifier}+f`)
  await expect(page.locator('.cm-search input[name="search"]')).toBeFocused()
})

test('protects a dirty buffer from external changes and prompts before closing', async () => {
  const page = await ready(await app.firstWindow())
  await pickFolder(page)
  await page.getByRole('button', { name: 'main.ts', exact: true }).click()
  await edit(page, 'my local edit')
  const external = join(project, 'replacement.tmp')
  await writeFile(external, 'external modification')
  await rename(external, file)
  await expect(
    page.getByText('File changed on disk. Reload it or save a copy.').first()
  ).toBeVisible()
  await expect(page.locator('.cm-content')).toHaveText('my local edit')
  await page.keyboard.press(`${modifier}+s`)
  await expect(page.getByRole('alert')).toContainText(/file changed on disk/i)
  expect(await readFile(file, 'utf8')).toBe('external modification')
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({
      response: 2,
      checkboxChecked: false
    })
  })
  await page.getByRole('button', { name: 'Close main.ts' }).click()
  await expect(page.locator('.cm-content')).toHaveText('my local edit')
  const window = await app.browserWindow(page)
  await window.evaluate((window) => window.close())
  await expect(page.locator('.cm-content')).toHaveText('my local edit')
  const copy = join(project, 'copy.ts')
  await app.evaluate(({ dialog }, copy) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: copy })
  }, copy)
  await page.getByRole('button', { name: 'Save As…', exact: true }).click()
  await expect(page.locator('.select-tab')).toHaveText('copy.ts')
  expect(await readFile(copy, 'utf8')).toBe('\uFEFFmy local edit')
})

test('keeps workspace access per window and shares global settings', async () => {
  const first = await ready(await app.firstWindow())
  await pickFolder(first)
  const another = app.waitForEvent('window')
  await first.keyboard.press(`${modifier}+Shift+n`)
  const second = await ready(await another)
  const inspect = (path: string) =>
    (window as Window & { noir: NoirAPI }).noir.read(path)
  await expect(first.evaluate(inspect, file)).resolves.toMatchObject({
    ok: true
  })
  await expect(second.evaluate(inspect, file)).resolves.toEqual({
    ok: false,
    error: 'outside'
  })
  await expect(
    second.evaluate(() => ({
      require: typeof Reflect.get(window, 'require'),
      process: typeof Reflect.get(window, 'process')
    }))
  ).resolves.toEqual({ require: 'undefined', process: 'undefined' })
  await second.getByRole('button', { name: 'Settings', exact: true }).click()
  await second.getByLabel('Show dotfiles').check()
  await second.getByLabel('Theme').selectOption('light')
  await second.getByRole('button', { name: 'Apply Settings' }).click()
  await expect(
    first.getByRole('button', { name: '.hidden', exact: true })
  ).toBeVisible()
  await expect(first.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(second.locator('html')).toHaveAttribute('data-theme', 'light')
})

test('creates and renames files from the explorer and saves every edited tab', async () => {
  const page = await ready(await app.firstWindow())
  await pickFolder(page)
  const explorer = page.getByRole('complementary')
  await explorer.getByRole('button', { name: 'New Folder' }).click()
  await page.getByRole('textbox', { name: 'Folder name' }).fill('src')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await explorer
    .getByRole('button', { name: 'src', exact: true })
    .click({ button: 'right' })
  await page
    .locator('.context-menu')
    .getByRole('button', { name: 'New File' })
    .click()
  await page.getByRole('textbox', { name: 'File name' }).fill('draft.js')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.locator('.select-tab')).toHaveText('draft.js')
  await edit(page, 'export const draft = true')
  await explorer
    .getByRole('button', { name: 'draft.js', exact: true })
    .click({ button: 'right' })
  await page.getByRole('button', { name: 'Rename', exact: true }).click()
  await page.getByRole('textbox', { name: 'File name' }).fill('index.js')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Rename', exact: true })
    .click()
  await expect(page.locator('.select-tab')).toHaveText('index.js')
  await expect(page.locator('.cm-content')).toHaveText(
    'export const draft = true'
  )
  await explorer.getByRole('button', { name: 'notes.md', exact: true }).click()
  await edit(page, '# Updated')
  await page.keyboard.press(`${modifier}+Alt+s`)
  await expect
    .poll(() => readFile(join(project, 'src', 'index.js'), 'utf8'))
    .toBe('export const draft = true')
  await expect
    .poll(() => readFile(join(project, 'notes.md'), 'utf8'))
    .toBe('# Updated')
  expect(
    await readFile(join(project, 'src', 'draft.js'), 'utf8').catch(() => null)
  ).toBeNull()
})
