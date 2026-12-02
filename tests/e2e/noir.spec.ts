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
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { defaultSettings } from '../../src/shared/constants'
import { themes } from '../../src/shared/theme'
import { BrowserHost } from '../fixtures/browser-host'
import { themeSamples } from '../fixtures/theme-samples'

let host: BrowserHost
let firstPage: Page
let fixture: string
let project: string
let file: string
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'

async function ready(page: Page) {
  await expect(page.getByRole('heading', { name: 'Noir' })).toBeVisible({
    timeout: 15000
  })
  return page
}

async function pickFolder(page: Page) {
  await page
    .getByRole('main')
    .getByRole('button', { name: 'Open Folder' })
    .click()
  await expect(
    page.getByRole('button', { name: 'main.ts', exact: true })
  ).toBeVisible()
}

async function edit(page: Page, text: string) {
  const editor = page.locator('.cm-content')
  await expect(editor).toBeFocused()
  const hasText = Boolean(await editor.textContent())
  await editor.press(`${modifier}+a`)
  if (hasText) {
    await expect
      .poll(() =>
        editor.evaluate((element) => {
          const selection = window.getSelection()
          return Boolean(
            selection &&
            !selection.isCollapsed &&
            element.contains(selection.anchorNode)
          )
        })
      )
      .toBe(true)
  }
  await page.keyboard.insertText(text)
  await expect(editor).toHaveText(text)
  await expect(page.locator('.statusbar')).toContainText('Unsaved')
}

test.beforeEach(async ({ context, page }) => {
  fixture = await realpath(await mkdtemp(join(tmpdir(), 'noir-e2e-')))
  project = join(fixture, 'sample')
  file = join(project, 'main.ts')
  await mkdir(project)
  await writeFile(file, '\uFEFFexport const initial = 1;\r\n')
  await writeFile(join(project, 'notes.md'), '# Hello')
  await writeFile(join(project, '.hidden'), 'hidden')
  host = new BrowserHost(context, project)
  firstPage = page
  await host.connect(page)
})

test.afterEach(async () => {
  if (fixture) await rm(fixture, { recursive: true, force: true })
})

test('opens a project and preserves edits, selection and undo across tabs', async () => {
  const page = await ready(firstPage)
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
  await expect(page.locator('.cm-content .cm-line')).toHaveCount(2)
  await page.locator('.cm-content').press(`${modifier}+s`)
  await expect
    .poll(() => readFile(file, 'utf8'))
    .toBe('\uFEFFexport const changed = 2;\r\n')
  await expect(page.locator('.statusbar')).toContainText('Saved')
  await page.keyboard.press(`${modifier}+f`)
  await expect(page.locator('.cm-search input[name="search"]')).toBeFocused()
})

test('keeps long files and tab overflow scrollable inside the workbench on resize', async () => {
  const longName = `long-${'filename-'.repeat(16)}.txt`
  const lineEnd = 'end of long line'
  const longLine = 'x'.repeat(8000) + lineEnd
  const tallName = 'ten-thousand-lines.txt'
  const extraTabs = Array.from({ length: 6 }, (_, index) => `tab-${index}.txt`)
  await Promise.all([
    writeFile(join(project, longName), longLine),
    writeFile(
      join(project, tallName),
      Array.from({ length: 10000 }, (_, index) => `line ${index + 1}`).join(
        '\n'
      )
    ),
    ...extraTabs.map((name) => writeFile(join(project, name), name))
  ])

  const page = firstPage
  const small = { width: 580, height: 400 }
  const wide = { width: 2520, height: 1080 }
  await page.setViewportSize(small)
  await ready(page)
  await pickFolder(page)
  const explorer = page.getByRole('complementary')
  for (const name of [...extraTabs, tallName, longName]) {
    await explorer.getByRole('button', { name, exact: true }).click()
  }

  const tabs = page.locator('.tabs')
  const scroller = page.locator('.cm-scroller')
  const content = page.locator('.cm-content')
  const longTab = tabs.getByRole('button', { name: longName, exact: true })
  await expect(tabs.locator('.editor-tab')).toHaveCount(8)
  await longTab.scrollIntoViewIfNeeded()
  await expect(longTab).toBeInViewport({ ratio: 1 })
  await expect
    .poll(() => tabs.evaluate((node) => node.scrollLeft))
    .toBeGreaterThan(0)

  async function expectWorkbenchInViewport() {
    for (const selector of [
      '.activity',
      '.explorer',
      '.tabs',
      '.breadcrumbs',
      '.cm-scroller',
      '.statusbar'
    ]) {
      await expect(page.locator(selector)).toBeInViewport({ ratio: 1 })
    }
    await expect
      .poll(() =>
        page.evaluate(() => {
          const root = document.documentElement
          return [
            root.scrollWidth - root.clientWidth,
            root.scrollHeight - root.clientHeight
          ]
        })
      )
      .toEqual([0, 0])
  }

  await content.press('End')
  await expect
    .poll(() => scroller.evaluate((node) => node.scrollLeft))
    .toBeGreaterThan(0)
  await expect(content).toContainText(lineEnd)
  await expect(page.locator('.statusbar')).toContainText(
    `Col ${longLine.length + 1}`
  )
  await expectWorkbenchInViewport()

  await tabs.getByRole('button', { name: tallName, exact: true }).click()
  await expect(content).toContainText('line 1')
  await page.getByRole('button', { name: 'Show Terminal' }).click()
  const terminal = page.getByRole('region', { name: 'Terminal' })
  await terminal.getByRole('button', { name: 'New Terminal' }).click()
  const separator = terminal.getByRole('separator')

  for (const viewport of [small, wide, small]) {
    await page.setViewportSize(viewport)
    await separator.press('End')
    await expect(terminal).toBeInViewport({ ratio: 1 })
    await expect(terminal.getByRole('tab', { name: 'Bash 1' })).toBeInViewport({
      ratio: 1
    })
    await expectWorkbenchInViewport()
    await content.press(`${modifier}+End`)
    await expect(
      content.getByText('line 10000', { exact: true })
    ).toBeInViewport()
    await expect
      .poll(() => scroller.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(0)
  }
})

test('protects a dirty buffer from external changes and prompts before closing', async () => {
  const page = await ready(firstPage)
  await pickFolder(page)
  await page.getByRole('button', { name: 'main.ts', exact: true }).click()
  await edit(page, 'my local edit')
  const external = join(project, 'replacement.tmp')
  await writeFile(external, 'external modification')
  await rename(external, file)
  await host.event(page, 'filesChanged', [file])
  await expect(
    page.getByText('File changed on disk. Reload it or save a copy.').first()
  ).toBeVisible()
  await expect(page.locator('.cm-content')).toHaveText('my local edit')
  await page.keyboard.press(`${modifier}+s`)
  await expect(page.getByRole('alert')).toContainText(/file changed on disk/i)
  expect(await readFile(file, 'utf8')).toBe('external modification')
  await page.getByRole('button', { name: 'Close main.ts' }).click()
  await expect(page.locator('.cm-content')).toHaveText('my local edit')
  await host.event(page, 'closeRequested', 1)
  await expect
    .poll(() => host.closeDecisions)
    .toEqual([{ id: 1, close: false }])
  await expect(page.locator('.cm-content')).toHaveText('my local edit')
  const copy = join(project, 'copy.ts')
  await page.getByRole('button', { name: 'Save As…', exact: true }).click()
  await expect(page.locator('.select-tab')).toHaveText('copy.ts')
  expect(await readFile(copy, 'utf8')).toBe('\uFEFFmy local edit')
})

test('keeps workspace access per window and shares global settings', async () => {
  const first = await ready(firstPage)
  await pickFolder(first)
  const another = firstPage.context().waitForEvent('page')
  await first.keyboard.press(`${modifier}+Shift+n`)
  const second = await ready(await another)
  const inspect = (page: Page) =>
    page.evaluate(async (path) => {
      const internals = Reflect.get(window, '__TAURI_INTERNALS__')
      return internals.invoke('noir', {
        request: { operation: 'read', input: path }
      })
    }, file)
  await expect(inspect(first)).resolves.toMatchObject({ ok: true })
  await expect(inspect(second)).resolves.toEqual({
    ok: false,
    error: 'outside'
  })
  await expect(
    second.evaluate(() => typeof Reflect.get(window, 'require'))
  ).resolves.toBe('undefined')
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
  const page = await ready(firstPage)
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
  const page = await ready(firstPage)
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
  const page = await ready(firstPage)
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

  const another = firstPage.context().waitForEvent('page')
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

test('integrated terminal keeps explicit sessions, tabs and input isolated', async ({
  context
}) => {
  const page = await ready(firstPage)
  await page.keyboard.press('Control+Backquote')
  const panel = page.getByRole('region', { name: 'Terminal' })
  const add = panel.getByRole('button', { name: 'New Terminal' })
  await expect(add).toBeDisabled()
  await page.keyboard.press('Control+Backquote')
  await pickFolder(page)
  await page.keyboard.press('Control+Backquote')
  await expect(panel.getByRole('combobox', { name: 'Shell' })).toHaveValue(
    'bash'
  )
  expect(host.terminalOpens).toHaveLength(0)

  await add.click()
  const firstTab = panel.getByRole('tab', { name: 'Bash 1' })
  const screen = panel.getByRole('tabpanel')
  const keyboard = screen.locator('textarea')
  await expect(firstTab).toHaveAttribute('aria-selected', 'true')
  await expect(keyboard).toBeFocused()
  await expect.poll(() => host.terminalReadCalls).toEqual([1])
  const data = Array.from(Buffer.from('\x1b[31m日本語\x1b[0m'))
  host.terminalOutput(page, 1, data.slice(0, 6))
  // Force a separate read between the fragments of the first UTF-8 character.
  await expect
    .poll(() => host.terminalReads[0]?.bytes)
    .toEqual(data.slice(0, 6))
  host.terminalOutput(page, 1, data.slice(6))
  await expect(screen.locator('.xterm-rows')).toContainText('日本語')
  await expect(screen.locator('.xterm-fg-1')).toContainText('日本語')
  await expect.poll(() => host.terminalReadCalls).toEqual([1, 1, 1])

  const cdp = await context.newCDPSession(page)
  await cdp.send('Input.imeSetComposition', {
    text: 'にほんご',
    selectionStart: 4,
    selectionEnd: 4
  })
  await expect(screen.locator('.composition-view')).toHaveText('にほんご')
  expect(host.terminalWrites).toHaveLength(0)
  await cdp.send('Input.imeSetComposition', {
    text: '日本語',
    selectionStart: 3,
    selectionEnd: 3
  })
  await cdp.send('Input.insertText', { text: '日本語' })
  await cdp.detach()
  await expect
    .poll(() =>
      Buffer.from(host.terminalWrites.flatMap(({ bytes }) => bytes)).toString()
    )
    .toBe('日本語')
  await page.keyboard.press('Control+w')
  await expect
    .poll(() =>
      Buffer.from(host.terminalWrites.flatMap(({ bytes }) => bytes)).toString()
    )
    .toBe('日本語\x17')
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.evaluate(() => navigator.clipboard.writeText('貼り付け'))
  await panel.getByRole('button', { name: 'Paste into Terminal' }).click()
  await expect
    .poll(() =>
      Buffer.from(host.terminalWrites.flatMap(({ bytes }) => bytes)).toString()
    )
    .toBe('日本語\x17貼り付け')

  const colored = await screen.locator('.xterm-fg-1').boundingBox()
  if (!colored) throw new Error('Expected colored terminal output')
  await page.mouse.move(colored.x + 1, colored.y + colored.height / 2)
  await page.mouse.down()
  await page.mouse.move(
    colored.x + colored.width - 1,
    colored.y + colored.height / 2
  )
  await page.mouse.up()
  await panel.getByRole('button', { name: 'Copy Selection' }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('日本語')

  const divider = panel.getByRole('separator')
  const height = await divider.getAttribute('aria-valuenow')
  const sizes = host.terminalSizes.length
  await divider.press('ArrowUp')
  await divider.press('ArrowUp')
  await expect(divider).not.toHaveAttribute('aria-valuenow', height ?? '')
  await expect.poll(() => host.terminalSizes.length).toBeGreaterThan(sizes)

  await panel.getByRole('combobox', { name: 'Shell' }).selectOption('sh')
  await add.click()
  const secondTab = panel.getByRole('tab', { name: 'sh 2' })
  await expect(secondTab).toHaveAttribute('aria-selected', 'true')
  await expect(screen.locator('.xterm-rows')).not.toContainText('日本語')
  await secondTab.press('ArrowLeft')
  await expect(firstTab).toBeFocused()
  await expect(screen.locator('.xterm-rows')).toContainText('日本語')

  await page.keyboard.press('Control+Backquote')
  await expect(panel).toBeHidden()
  await page.keyboard.press('Control+Backquote')
  await expect(screen.locator('.xterm-rows')).toContainText('日本語')

  const other = await context.newPage()
  await host.connect(other)
  await ready(other)
  await pickFolder(other)
  await other.keyboard.press('Control+Backquote')
  await expect(other.getByRole('tabpanel')).toHaveCount(0)
  expect(host.terminalOpens.map(({ shell }) => shell)).toEqual(['bash', 'sh'])

  await firstTab.click()
  host.terminalOutput(page, 1, [], true)
  await expect(screen.getByRole('status')).toHaveText('Shell exited.')
  const written = host.terminalWrites.length
  await keyboard.press('a')
  expect(host.terminalWrites).toHaveLength(written)
  await panel.getByRole('button', { name: 'Close Terminal' }).click()
  await expect(firstTab).toHaveCount(0)
  await expect(secondTab).toHaveAttribute('aria-selected', 'true')
  await host.event(page, 'settingsChanged', {
    preferences: {
      ...defaultSettings.preferences,
      theme: 'light',
      fontSize: 18,
      locale: 'ja'
    },
    recent: []
  })
  const localizedScreen = page
    .getByRole('region', { name: 'ターミナル' })
    .getByRole('tabpanel')
  await expect(localizedScreen.locator('textarea')).toHaveAttribute(
    'aria-label',
    'ターミナル入力'
  )
  await expect(localizedScreen.locator('.xterm-rows')).toHaveCSS(
    'font-size',
    '18px'
  )
})

test('Run Manager detects on demand and streams the explicitly selected command', async () => {
  const page = await ready(firstPage)
  await pickFolder(page)
  const requests: string[] = []
  await page.exposeFunction('recordRunnerRequest', (operation: string) => {
    requests.push(operation)
  })
  await page.evaluate(() => {
    const browser =
      window as unknown as import('../fixtures/tauri-browser').BrowserTestWindow & {
        recordRunnerRequest: (operation: string) => Promise<void>
      }
    const original = browser.noirTestInvoke
    let status: import('../../src/shared/ipc').ProjectProcessStatus = {
      id: 1,
      pid: 101,
      action: 'run',
      state: 'running',
      exitCode: null,
      elapsedMs: 0
    }
    let finish: (() => void) | undefined
    let denyPreview = true
    let approved = false
    browser.noirTestInvoke = async (command, args) => {
      const { request } = (args ?? {}) as {
        request?:
          | import('../../src/shared/ipc').ProjectProcessRequest
          | { operation: 'detectProject' }
      }
      if (command === 'noir' && request?.operation === 'detectProject') {
        await browser.recordRunnerRequest(request.operation)
        return {
          ok: true,
          value: {
            frameworks: ['node', 'vite'],
            packageManager: 'npm',
            requiredTools: ['node', 'npm', 'cargo'],
            commands: [
              { kind: 'run', program: 'npm', args: ['run', 'dev'] },
              { kind: 'run', program: 'npm', args: ['run', 'start'] },
              { kind: 'build', program: 'npm', args: ['run', 'build'] }
            ]
          }
        }
      }
      if (command === 'live_preview') {
        const { request } = args as {
          request: import('../../src/shared/ipc').PreviewRequest
        }
        const size = 'width' in request ? `:${request.width}` : ''
        await browser.recordRunnerRequest(`preview:${request.operation}${size}`)
        if (
          request.operation === 'show' ||
          request.operation === 'showEmbedded'
        ) {
          if (denyPreview) {
            denyPreview = false
            throw 'access'
          }
          if (request.url.includes('8787')) throw 'unsupported'
          if (!approved || request.id !== status.id) throw 'access'
          return 42
        }
        if (request.token !== 42) throw 'missing'
        return request.operation === 'destroy' ? null : 42
      }
      if (command === 'open_local_url') {
        await browser.recordRunnerRequest(
          `open:${(args as { url: string }).url}`
        )
        return
      }
      if (command === 'detect_environment') {
        const { tool } = args as { tool: string }
        return {
          tool,
          installed: tool !== 'cargo',
          version: tool === 'cargo' ? null : '24.0.0',
          path: null,
          error: null
        }
      }
      if (
        command !== 'project_process' ||
        !request ||
        request.operation === 'detectProject'
      )
        return original(command, args)
      if (request.operation === 'run') {
        await browser.recordRunnerRequest(`run:${request.script}`)
        // Model a native confirmation denial on the first attempt.
        if (!approved) {
          approved = true
          throw 'access'
        }
      }
      if (request.operation === 'stop') {
        status = { ...status, state: 'stopped', exitCode: 143, elapsedMs: 1200 }
        finish?.()
      }
      if (request.operation === 'output') {
        const chunks =
          request.cursor === 0
            ? [
                {
                  stream: 'stdout',
                  bytes: Array.from(
                    new TextEncoder().encode(
                      'Ready http://localhost:5173/\nhttp://127.0.0.1:8787/\n' +
                        'x'.repeat(4000)
                    )
                  )
                },
                {
                  stream: 'stderr',
                  bytes: Array.from(
                    new TextEncoder().encode('Warning from script')
                  )
                }
              ]
            : []
        if (request.cursor > 0 && status.state === 'running')
          await new Promise<void>((resolve) => {
            finish = resolve
          })
        return {
          type: 'output',
          value: {
            status,
            chunks,
            nextCursor: 2,
            hasMore: false,
            truncated: false
          }
        }
      }
      return { type: 'status', value: status }
    }
  })

  expect(requests).toEqual([])
  await page.getByRole('button', { name: 'Run Manager' }).click()
  const manager = page.getByRole('complementary', { name: 'Run Manager' })
  await expect(manager.getByText('Node.js, Vite')).toBeVisible()
  await expect(manager.getByText('cargo Missing')).toBeVisible()
  await expect(
    manager.getByRole('button', { name: 'Test', exact: true })
  ).toBeDisabled()
  await expect(
    manager.getByRole('button', { name: 'Build', exact: true })
  ).toBeEnabled()
  await manager.getByLabel('Run command').selectOption('start')
  expect(requests).toEqual(['detectProject'])
  const run = manager.getByRole('button', { name: 'Run', exact: true })
  await run.click()
  await expect(manager.getByRole('alert')).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Output', exact: true })
  ).toHaveCount(0)
  await run.click()
  const output = page.getByRole('region', { name: 'Output', exact: true })
  await expect(output.getByLabel('stdout', { exact: true })).toContainText(
    'Ready'
  )
  await output.getByRole('button', { name: 'stderr', exact: true }).click()
  await expect(output.getByLabel('stderr', { exact: true })).toHaveText(
    'Warning from script'
  )
  await expect(manager.getByRole('status')).toHaveText('Running')
  await expect(manager.getByText('101', { exact: true })).toBeVisible()
  expect(requests).toEqual(['detectProject', 'run:start', 'run:start'])
  const localUrl = manager.getByLabel('Local URL')
  await expect(localUrl.locator('option')).toHaveCount(2)
  const showPreview = manager.getByRole('button', { name: 'Show preview' })
  const reload = manager.getByRole('button', { name: 'Reload preview' })
  await showPreview.click()
  await expect(manager.getByRole('alert')).toBeVisible()
  expect(requests.at(-1)).toBe('preview:show')
  await expect(reload).toHaveCount(0)
  await showPreview.click()
  await reload.click()
  await manager.getByRole('button', { name: 'Hide preview' }).click()
  await showPreview.click()
  await manager.getByRole('button', { name: 'Close preview' }).click()
  await expect(reload).toHaveCount(0)
  expect(requests.slice(-5)).toEqual([
    'preview:show',
    'preview:reload',
    'preview:hide',
    'preview:show',
    'preview:destroy'
  ])
  await manager.getByRole('button', { name: 'Test child preview' }).click()
  await manager.getByRole('button', { name: 'Widen test preview' }).click()
  await manager.getByRole('button', { name: 'Close preview' }).click()
  expect(requests.slice(-3)).toEqual([
    'preview:showEmbedded:33',
    'preview:resize:45',
    'preview:destroy'
  ])
  await expect(
    manager.getByRole('button', { name: 'Widen test preview' })
  ).toHaveCount(0)
  await localUrl.selectOption('http://127.0.0.1:8787/')
  await manager.getByRole('button', { name: 'Open in browser' }).click()
  expect(requests.at(-1)).toBe('open:http://127.0.0.1:8787/')

  await showPreview.click()
  await expect(
    manager.getByText(
      'The built-in preview is unavailable. Opened in your browser.'
    )
  ).toBeVisible()
  expect(requests.slice(-2)).toEqual([
    'preview:show',
    'open:http://127.0.0.1:8787/'
  ])

  const panels = page.getByRole('group', { name: 'Bottom panel' })
  await panels.getByRole('button', { name: 'Terminal' }).click()
  await expect(page.getByRole('region', { name: 'Terminal' })).toBeVisible()
  await panels.getByRole('button', { name: 'Output' }).click()
  await expect(output.getByLabel('stdout', { exact: true })).toContainText(
    'Ready'
  )
  await page.setViewportSize({ width: 450, height: 360 })
  await expect(output).toBeInViewport({ ratio: 1 })
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollWidth - innerWidth,
      document.documentElement.scrollHeight - innerHeight
    ])
  ).toEqual([0, 0])
  await manager.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(manager.getByRole('status')).toHaveText('Stopped')
  await expect(
    manager.getByRole('button', { name: 'Open in browser' })
  ).toBeDisabled()
  await expect(manager.getByRole('button', { name: 'Copy URL' })).toBeDisabled()
  await expect(manager.getByText('143', { exact: true })).toBeVisible()
  await expect(manager.getByText('1.2 s', { exact: true })).toBeVisible()
})
