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
import { themes } from '../../src/shared/theme'
import type { NoirAPI } from '../../src/shared/ipc'
import { themeSamples } from '../fixtures/theme-samples'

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

function rgb(hex: string) {
  const channels = hex.slice(1).match(/../g) ?? []
  return `rgb(${channels.map((channel) => parseInt(channel, 16)).join(', ')})`
}

test('renders Noir syntax in every supported language', async () => {
  const testInfo = test.info()
  for (const [name, text] of themeSamples) {
    await writeFile(join(project, name), text)
  }
  const page = await ready(await app.firstWindow())
  await pickFolder(page)
  for (const [name, , roles] of themeSamples) {
    await page
      .getByRole('complementary')
      .getByRole('button', { name, exact: true })
      .click()
    for (const [token, role] of Object.entries(roles)) {
      const span = page
        .locator('.cm-line span')
        .filter({ hasText: token })
        .first()
      await expect(span).toHaveCSS('color', rgb(themes.dark.syntax[role]))
      if (role === 'invalid')
        await expect(span).toHaveCSS('text-decoration-style', 'wavy')
    }
    if (process.env.NOIR_THEME_SCREENSHOTS === '1') {
      await page.screenshot({ path: testInfo.outputPath(`dark-${name}.png`) })
    }
  }
})

test('applies theme and typography in a live editor without losing selection or undo', async () => {
  const testInfo = test.info()
  const page = await ready(await app.firstWindow())
  await pickFolder(page)
  await page.getByRole('button', { name: 'main.ts', exact: true }).click()
  const editor = page.locator('.cm-editor')
  const content = page.locator('.cm-content')
  const scroller = page.locator('.cm-scroller')
  const line = page.locator('.cm-activeLine')
  const selection = page.locator('.cm-selectionBackground').first()

  await expect(editor).toHaveCSS(
    'background-color',
    rgb(themes.dark.editor.background)
  )
  await expect(scroller).toHaveCSS('font-size', '14px')
  await expect(scroller).toHaveCSS('line-height', '22.4px')
  await expect(scroller).toHaveCSS('font-weight', '400')
  await expect(scroller).toHaveCSS('letter-spacing', 'normal')
  await expect(scroller).toHaveCSS('font-variant-ligatures', 'none')
  await edit(page, 'const 日本語 = "日本語";')
  await page.keyboard.press('Home')
  await expect(page.locator('.cm-cursor-primary')).toHaveCSS(
    'border-left-width',
    '2px'
  )
  for (let index = 0; index < 9; index++)
    await page.keyboard.press('Shift+ArrowRight')
  const selected = 'const 日本語'
  const selectedText = () =>
    page.evaluate(() => window.getSelection()?.toString())
  await expect.poll(selectedText).toBe(selected)

  async function verifySurface(mode: 'dark' | 'light') {
    const colors = themes[mode].editor
    await expect(editor).toHaveCSS('background-color', rgb(colors.background))
    await expect(selection).toHaveCSS('background-color', rgb(colors.selection))
    await expect
      .poll(() =>
        line.evaluate(
          (node) => getComputedStyle(node, '::before').backgroundColor
        )
      )
      .toBe(rgb(colors['active-line']))

    // Sample blank pixels of the active line and of its selection to verify the paint order.
    const active = await line.boundingBox()
    const range = await selection.boundingBox()
    if (!active || !range) throw new Error('Missing active line or selection')
    const points = [
      {
        x: Math.floor(active.x) + 4,
        y: Math.floor(active.y + active.height / 2)
      },
      { x: Math.floor(range.x) + 2, y: Math.floor(range.y) + 1 }
    ]
    const screenshot = await page.screenshot({ scale: 'css' })
    const pixels = await page.evaluate(
      async ({ data, points }) => {
        const image = new Image()
        image.src = `data:image/png;base64,${data}`
        await image.decode()
        const canvas = Object.assign(document.createElement('canvas'), {
          width: image.width,
          height: image.height
        })
        const context = canvas.getContext('2d')
        if (!context) throw new Error('Cannot read screenshot pixels')
        context.drawImage(image, 0, 0)
        return points.map(({ x, y }) => {
          const [red, green, blue] = context.getImageData(x, y, 1, 1).data
          return `rgb(${red}, ${green}, ${blue})`
        })
      },
      { data: screenshot.toString('base64'), points }
    )
    expect(pixels).toEqual([rgb(colors['active-line']), rgb(colors.selection)])
    if (process.env.NOIR_THEME_SCREENSHOTS === '1') {
      await page.screenshot({
        path: testInfo.outputPath(`${mode}-selection.png`)
      })
    }
  }

  await verifySurface('dark')

  const another = app.waitForEvent('window')
  await page.keyboard.press(`${modifier}+Shift+n`)
  const second = await ready(await another)
  await second.getByRole('button', { name: 'Settings', exact: true }).click()
  await second.getByLabel('Theme').selectOption('light')
  await second.getByLabel('Editor font').fill('Noir Test Missing Font')
  await second.getByLabel('Font size').fill('18')
  await second.getByLabel('Line height').fill('2')
  await second.getByLabel('Font ligatures').check()
  await second.getByRole('button', { name: 'Apply Settings' }).click()
  await expect(scroller).toHaveCSS(
    'font-family',
    /Noir Test Missing Font.*Noto Sans Mono CJK JP/
  )
  await expect(scroller).toHaveCSS('font-size', '18px')
  await expect(scroller).toHaveCSS('line-height', '36px')
  await expect(scroller).toHaveCSS(
    'font-variant-ligatures',
    'common-ligatures contextual'
  )
  await expect(content).toHaveText('const 日本語 = "日本語";')
  await expect(
    page.locator('.cm-line span').filter({ hasText: 'const' })
  ).toHaveCSS('color', rgb(themes.light.syntax.keyword))
  await expect.poll(selectedText).toBe(selected)
  await verifySurface('light')

  if (process.env.NOIR_THEME_SCREENSHOTS === '1') {
    const cdp = await page.context().newCDPSession(page)
    for (const type of [
      'protanopia',
      'deuteranopia',
      'tritanopia',
      'achromatopsia'
    ] as const) {
      await cdp.send('Emulation.setEmulatedVisionDeficiency', { type })
      await page.screenshot({ path: testInfo.outputPath(`light-${type}.png`) })
    }
    await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'none' })
    await cdp.detach()
  }

  await page.bringToFront()
  await page.keyboard.press(`${modifier}+z`)
  await expect(content).toContainText('export const initial = 1;')

  await page.keyboard.press('End')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', {
    text: 'にほんご',
    selectionStart: 4,
    selectionEnd: 4
  })
  await expect(content).toContainText('にほんご')
  await cdp.send('Input.imeSetComposition', {
    text: '日本語',
    selectionStart: 3,
    selectionEnd: 3
  })
  await cdp.send('Input.insertText', { text: '日本語' })
  await expect(content).toContainText('日本語')
  await expect(content).not.toContainText('にほんご')
  await cdp.detach()
})
