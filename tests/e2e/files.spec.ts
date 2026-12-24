/** Hidden Electron file gestures. Keep the desktop clipboard, native dialogs,
 * Quick Look, default apps and Finder untouched during unattended tests. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { drag, test } from './app'
import { stations } from './markdown'

async function pasteImage(page: Page) {
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 480
    canvas.height = 240
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas unavailable')
    ctx.fillStyle = '#18191c'
    ctx.fillRect(0, 0, 480, 240)
    ctx.strokeStyle = '#8a8d94'
    ctx.lineWidth = 3
    const tree = new Path2D('M240 200V140Q240 100 165 95T90 40 M240 140Q240 100 315 95T390 40')
    ctx.stroke(tree)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve))
    if (!blob) throw new Error('Missing PNG')
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([blob], 'tree.png', { type: 'image/png' }))
    const target = document.activeElement ?? document.body
    target.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    )
  })
}

async function expectImagePreview(page: Page, naturalWidth: number) {
  const dialog = page.getByRole('dialog')
  const image = dialog.getByRole('img')
  await expect(image).toHaveJSProperty('naturalWidth', naturalWidth)
  const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  expect(await dialog.boundingBox()).toEqual({
    x: expect.closeTo(width * 0.1, 0),
    y: expect.closeTo(height * 0.1, 0),
    width: expect.closeTo(width * 0.8, 0),
    height: expect.closeTo(height * 0.8, 0),
  })
  // The image box must use the space below the controls. Containment keeps
  // both edges visible even when the picture is much taller than that box.
  const box = await image.boundingBox()
  expect(box?.width).toBeGreaterThan(width * 0.75)
  expect(box?.height).toBeGreaterThan(height * 0.6)
  await expect(image).toHaveCSS('object-fit', 'contain')
  await expect(image).toBeInViewport({ ratio: 1 })
}

test('paste, resize, connect, drop Markdown, preview and reopen both files', async ({
  tangent,
}, info) => {
  const { page } = await tangent.launch()
  const canvas = page.getByRole('region', { name: 'Canvas' })
  await expect(canvas).toBeVisible()
  await page.mouse.move(390, 146)
  await pasteImage(page)
  const block = page.locator('.block').first()
  const image = block.getByRole('img')
  await expect(image).toHaveJSProperty('naturalWidth', 480)
  await expect(block).toHaveText('tree.png')
  expect(await block.boundingBox()).toMatchObject({ x: 390, y: 146, width: 264 })
  const corner = await block.getByRole('button', { name: 'Resize image' }).boundingBox()
  if (!corner) throw new Error('Missing resize corner')
  await drag(page, corner.x + 6, corner.y + 6, 80, 40)
  await expect.poll(() => image.boundingBox()).toMatchObject({ width: 342, height: 171 })
  await page.keyboard.press('Meta+z')
  await expect.poll(() => block.boundingBox()).toMatchObject({ width: 264 })
  await page.keyboard.press('Meta+Shift+z')
  await expect.poll(() => block.boundingBox()).toMatchObject({ width: 344 })
  await page.keyboard.press('Meta+y')
  const dialog = page.getByRole('dialog')
  await expectImagePreview(page, 480)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.keyboard.press('Tab')
  const field = page.getByRole('textbox')
  await expect(field).toBeFocused()
  await field.fill('A chemical system that evolves')
  await page.keyboard.press('Escape')
  await expect(page.locator('.react-flow__edge')).toHaveCount(1)
  const source = info.outputPath('definitions.md')
  const markdown = '# Definitions\n\nA **working** definition.'
  writeFileSync(source, markdown)
  const child = page.locator('.block').last()
  await child.drop({ files: source })
  const chip = child.getByRole('button', { name: 'Preview definitions.md' })
  await expect(chip).toBeVisible()
  await expect(chip.locator('.file-type')).toHaveText('md')
  await page.screenshot({ path: info.outputPath('attachments.png') })
  await chip.click()
  await expect(dialog.getByRole('heading', { name: 'Definitions', exact: true })).toBeVisible()
  await expect(dialog.locator('strong')).toHaveText('working')
  await expect(dialog).toHaveCSS('width', '720px')
  await page.screenshot({ path: info.outputPath('preview.png') })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await tangent.quit()
  const board = tangent.read()
  expect(board.blocks).toMatchObject([
    { text: '', width: 344, rev: 0, files: [{ name: 'tree.png', mediaType: 'image/png' }] },
    { rev: 2, files: [{ name: 'definitions.md', mediaType: 'text/markdown' }] },
  ])
  const path = board.blocks[1]?.files[0]?.path ?? ''
  expect(path).toMatch(/^assets\/[a-f0-9]{64}\.md$/)
  expect(readFileSync(join(tangent.boards, board.id, path), 'utf8')).toBe(markdown)
  writeFileSync(source, 'changed')
  const reopened = await tangent.launch()
  await expect(reopened.page.getByRole('img', { name: 'tree.png' })).toHaveJSProperty(
    'naturalWidth',
    480,
  )
  await expect(reopened.page.locator('.block').first()).toHaveCSS('width', '344px')
  await reopened.page.getByRole('button', { name: 'Preview definitions.md' }).click()
  await expect(reopened.page.getByRole('dialog').locator('strong')).toHaveText('working')
})

test('editing keeps focus while pasting, removing and undoing the same image twice', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await expect(page.locator('.react-flow')).toBeVisible()
  await page.mouse.dblclick(600, 180)
  const field = page.getByRole('textbox')
  await expect(field).toBeFocused()
  await field.fill('Topic')
  await pasteImage(page)
  await expect(page.locator('.attachments img')).toHaveJSProperty('naturalWidth', 480)
  await expect(field).toBeFocused()
  await pasteImage(page)
  const remove = page.getByRole('button', { name: 'Remove tree.png' })
  await expect(remove).toHaveCount(2)
  await remove.first().click()
  await expect(field).toBeFocused()
  await expect(remove).toHaveCount(1)
  await page.keyboard.press('Meta+z')
  await expect(remove).toHaveCount(2)
  await page.keyboard.press('Meta+Shift+z')
  await expect(remove).toHaveCount(1)
  await remove.click()
  await expect(remove).toHaveCount(0)
  await expect(field).toHaveValue('Topic')
  await tangent.quit()
  const board = tangent.read()
  expect(board.blocks).toMatchObject([{ text: 'Topic', rev: 7, files: [] }])
  expect(readdirSync(join(tangent.boards, board.id, 'assets'))).toHaveLength(1)
})

test('HTML scripts run in a separate sandbox, and Escape dismisses the focused frame', async ({
  tangent,
}) => {
  const { app, page } = await tangent.launch()
  await expect(page.locator('.react-flow')).toBeVisible()
  await page.mouse.dblclick(600, 180)
  await page.getByRole('textbox').fill('Illustration')
  await page.keyboard.press('Escape')
  const html = `<button>Waiting</button><script>
    const button = document.querySelector('button')
    let isolated = false
    try { parent.document.title } catch { isolated = true }
    if (isolated && !window.require && !window.process && !window.tangent &&
        !window.ipcRenderer && window.origin === 'null') button.textContent = 'Isolated'
    button.onclick = () => { button.textContent = 'Ran' }
  </script>`
  await page.locator('.block').drop({
    files: {
      name: 'figure.html',
      mimeType: 'text/html',
      buffer: Buffer.from(html),
    },
  })
  await page.getByRole('button', { name: 'Preview figure.html' }).click()
  const frame = page.frameLocator('iframe').getByRole('button')
  await expect(frame).toHaveText('Isolated')
  await frame.click()
  await expect(frame).toHaveText('Ran')
  // Route this key through Electron. Playwright's CDP keyboard bypasses
  // before-input-event, where native Escape leaves a focused child frame.
  await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents
    contents?.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    contents?.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  })
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('picker cancellation, toolbar import, canvas drop, Open and Finder use board-owned copies', async ({
  tangent,
}, info) => {
  const { page, app } = await tangent.launch()
  await expect(page.locator('.react-flow')).toBeVisible()
  const folder = join(tangent.boards, tangent.read().id)
  const source = info.outputPath('tree.svg')
  writeFileSync(
    source,
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><circle cx="60" cy="45" r="30"/></svg>',
  )
  await app.evaluate(({ dialog, shell }, source) => {
    let calls = 0
    Object.assign(dialog, {
      showOpenDialog: async (_win: unknown, options: Electron.OpenDialogOptions) => {
        if (
          !options.filters?.[0]?.extensions.includes('svg') ||
          options.properties?.[0] !== 'openFile'
        )
          throw new Error('Expected image picker')
        process.env.TANGENT_TEST_PICK = String(++calls)
        return { canceled: calls === 1, filePaths: [source] }
      },
    })
    shell.openPath = async (path) => {
      process.env.TANGENT_TEST_OPEN = path
      return ''
    }
    shell.showItemInFolder = (path) => {
      process.env.TANGENT_TEST_REVEAL = path
    }
  }, source)
  await page.keyboard.press('i')
  await expect.poll(() => app.evaluate(() => process.env.TANGENT_TEST_PICK)).toBe('1')
  await expect(page.locator('.block')).toHaveCount(0)
  await page.getByRole('button', { name: 'Image', exact: true }).click()
  const image = page.getByRole('img', { name: 'tree.svg' })
  await expect(image).toHaveJSProperty('naturalWidth', 120)
  await page.getByText('tree.svg').click()
  const sheet = page.getByRole('dialog')
  await sheet.getByRole('button', { name: 'Open' }).click()
  await sheet.getByRole('button', { name: 'Show in Finder' }).click()
  const asset = readdirSync(join(folder, 'assets'))[0] ?? ''
  expect(asset).toMatch(/^[a-f0-9]{64}\.svg$/)
  const path = join(folder, 'assets', asset)
  await expect
    .poll(() =>
      app.evaluate(() => [process.env.TANGENT_TEST_OPEN, process.env.TANGENT_TEST_REVEAL]),
    )
    .toEqual([path, path])
  await sheet.getByRole('button', { name: 'Close preview' }).click()
  await expect(sheet).toHaveCount(0)
  await page.locator('.react-flow__pane').drop({ files: source }, { position: { x: 100, y: 85 } })
  await expect(image).toHaveCount(2)
  await expect
    .poll(() => page.locator('.block').last().boundingBox())
    .toMatchObject({ x: 316, y: 133 })
  expect(readdirSync(join(folder, 'assets'))).toEqual([asset])
})

test('multi-file drop previews the first file by key, routes other types to Quick Look and undoes together', async ({
  tangent,
}) => {
  const { page, app } = await tangent.launch()
  await expect(page.locator('.react-flow')).toBeVisible()
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) throw new Error('Missing window')
    win.previewFile = (path, name) => {
      process.env.TANGENT_TEST_QUICK_LOOK = path
      process.env.TANGENT_TEST_NAME = name
    }
  })
  await page.mouse.dblclick(500, 180)
  await page.getByRole('textbox').fill('A note')
  await page.keyboard.press('Escape')
  const block = page.locator('.block')
  await block.drop({
    files: [
      { name: 'First.md', mimeType: 'text/markdown', buffer: Buffer.from('## First') },
      {
        name: 'Other.xyzzy',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from([255, 0, 12]),
      },
    ],
  })
  await expect(block.locator('.attachment')).toHaveCount(2)
  await page.keyboard.press('Meta+y')
  await expect(
    page.getByRole('dialog').getByRole('heading', { name: 'First', exact: true }),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await block.getByRole('button', { name: 'Preview Other.xyzzy' }).click()
  await expect.poll(() => app.evaluate(() => process.env.TANGENT_TEST_NAME)).toBe('Other.xyzzy')
  const path = await app.evaluate(() => process.env.TANGENT_TEST_QUICK_LOOK)
  expect(path).toContain(join(tangent.boards, tangent.read().id, 'assets'))
  expect(readFileSync(path ?? '')).toEqual(Buffer.from([255, 0, 12]))
  await expect(page.locator('.preview')).toHaveCount(0)
  await page.keyboard.press('Meta+z')
  await expect(block).toHaveText('A note')
  await page.keyboard.press('Shift+Meta+z')
  await expect(block.locator('.attachment')).toHaveCount(2)
})

test('a new board waits for the preceding paste, then starts without files', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await expect(page.locator('.react-flow')).toBeVisible()
  await page.mouse.dblclick(520, 180)
  await page.getByRole('textbox').fill('Stay here')
  await pasteImage(page)
  await page.keyboard.press('Meta+n')
  const name = page.getByLabel('Board name')
  await name.fill('Second')
  await name.press('Enter')
  await expect(page.locator('header h1')).toHaveText('Second')
  await expect(page.locator('.block')).toHaveCount(0)
  await page.getByRole('button', { name: 'Untitled', exact: true }).click()
  await expect(page.getByText('Stay here')).toBeVisible()
  await expect(page.locator('.attachments img')).toHaveJSProperty('naturalWidth', 480)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('preview a tall thumbnail and a pasted file in order while resizing with Path open', async ({
  tangent,
}, info) => {
  const { app, page } = await tangent.launch()
  await expect(page.locator('.react-flow')).toBeVisible()
  await page.mouse.dblclick(250, 130)
  const editor = page.getByRole('textbox', { name: 'Block text' })
  await editor.fill('# A chemical system that evolves\nNASA’s working definition.')
  await page.keyboard.press('Escape')
  const block = page.locator('.block')
  await block.drop({
    files: {
      name: 'cell.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="240" viewBox="0 0 80 240"><ellipse cx="40" cy="120" rx="38" ry="118" fill="#c9cbd0"/><circle cx="28" cy="95" r="16" fill="#5a5d64"/></svg>',
      ),
    },
  })
  await expect(block.getByRole('img')).toHaveCSS('width', '24px')
  await page.keyboard.press('p')
  const panel = page.getByRole('complementary', { name: 'What the agent gets' })
  await expect(panel).toBeVisible()
  await block.getByText('NASA’s working definition.').dblclick()
  await expect(editor).toBeFocused()
  await editor.evaluate((input) => {
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File(['# Cells'], 'notes.md', { type: 'text/markdown' }))
    input.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    )
  })
  await expect(block.getByRole('button', { name: /Remove/ })).toHaveCount(2)
  await expect(editor).toBeFocused()
  await page.keyboard.press('Meta+y')
  await expectImagePreview(page, 80)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(840, 520))
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([840, 520])
  await expectImagePreview(page, 80)
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: 'Open' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Show in Finder' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Close preview' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.locator('.preview')).toHaveCount(0)
  await expect(panel).toBeVisible()
  await expect(block.getByRole('button', { name: /Remove/ })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('strip.png') })
  await block.getByRole('button', { name: 'Preview notes.md' }).click()
  await expect(page.getByRole('heading', { name: 'Cells' })).toBeVisible()
})

test('the selected path follows imported files through preview, copy and undo', async ({
  tangent,
}, info) => {
  const { app, page } = await tangent.launch()
  await expect(page.locator('.react-flow')).toBeVisible()
  // Only the native write is replaced. Compare the copied path to the actual
  // board-owned filenames, including the image parent's empty message.
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = async (value) => {
      process.env.TANGENT_TEST_COPY = value
    }
  })
  await page.mouse.move(390, 146)
  await pasteImage(page)
  await expect(page.locator('.block img')).toHaveJSProperty('naturalWidth', 480)
  await page.keyboard.press('Tab')
  await page.getByRole('textbox').fill('Explain this tree')
  await page.keyboard.press('Escape')
  await page.keyboard.press('p')
  const panel = page.getByRole('complementary', { name: 'What the agent gets' })
  const files = panel.locator('.path-files')
  await expect(files).toHaveText(['tree.png'])
  const child = page.locator('.block').last()
  await child.drop({
    files: { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Tree notes') },
  })
  await expect(files).toHaveText(['tree.png', 'notes.md'])
  await expect(page.locator('.on-path .block')).toHaveCount(2)
  await expect(page.locator('.react-flow__edge.on-path')).toHaveCount(1)
  await page.keyboard.press('Meta+y')
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Tree notes' })).toBeVisible()
  await page.keyboard.press('p')
  await page.keyboard.press('Escape')
  await expect(panel).toBeVisible()
  await page.screenshot({ path: info.outputPath('file-path.png') })
  await panel.getByRole('button', { name: 'Copy as JSON' }).click()
  await expect(page.getByText('Path copied as JSON')).toBeVisible()
  const copied = await app.evaluate(() => process.env.TANGENT_TEST_COPY)
  await expect.poll(() => tangent.read().blocks[1]?.files.length).toBe(1)
  const [image, text] = tangent.read().blocks
  expect(copied?.split('\n').map((line) => JSON.parse(line))).toEqual([
    { id: 1, type: 'user', message: '', references: { attachments: [image?.files[0]?.path] } },
    {
      id: 2,
      type: 'user',
      message: 'Explain this tree',
      references: { attachments: [text?.files[0]?.path] },
    },
  ])
  await page.keyboard.press('Meta+z')
  await expect(files).toHaveText(['tree.png'])
  await expect(child.locator('.attachment')).toHaveCount(0)
  await page.keyboard.press('Shift+Meta+z')
  await expect(files).toHaveText(['tree.png', 'notes.md'])
})

async function attachMarkdown(page: Page, text: string, source: string) {
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await page.mouse.dblclick(390, 100)
  await page.getByRole('textbox').fill(text)
  await page.keyboard.press('Escape')
  const block = page.locator('.block')
  await block.drop({ files: source }, { position: { x: 10, y: 10 } })
  await expect(block.locator('.attachment')).toBeVisible()
  return block
}

test('block and file Markdown keep GFM content inert', async ({ tangent }, info) => {
  const text = [
    stations,
    'Visit https://example.invalid or read ~draft~ ~~old~~ notes.[^1]',
    '- [x] Review',
    '<img src="https://example.invalid/raw.png">',
    '[^1]: Source notes.',
  ].join('\n\n')
  const { page } = await tangent.launch()
  const url = page.url()
  const requests: string[] = []
  page.on('request', (request) => {
    if (/^https?:/.test(request.url())) requests.push(request.url())
  })
  const source = info.outputPath('stations.md')
  writeFileSync(source, text)
  const block = await attachMarkdown(page, text, source)
  await block.getByRole('button', { name: 'more', exact: true }).click()
  const dialog = page.getByRole('dialog')
  for (const reader of [block, dialog]) {
    if (reader === dialog) await page.keyboard.press('Meta+y')
    await expect(reader.getByRole('table')).toHaveCount(1)
    await expect(reader.getByRole('checkbox')).toBeDisabled()
    await expect(reader.getByRole('listitem').filter({ hasText: 'Review' })).toHaveCSS(
      'list-style-type',
      'none',
    )
    await expect(reader.locator('del')).toHaveText('old')
    await expect(reader).toContainText('~draft~')
    await expect(reader).toContainText('<img src="https://example.invalid/raw.png">')
    await expect(reader.locator('section')).toContainText('Source notes.')
    await expect(reader.locator('section')).toHaveCSS('overflow', 'visible')
    await expect(reader.locator('a, img, iframe, script')).toHaveCount(0)
    await expect(reader.getByRole('cell', { name: 'map' })).toBeVisible()
    await reader.getByText('report', { exact: true }).click()
    await reader.getByText('https://example.invalid', { exact: true }).click()
    expect(page.url()).toBe(url)
    expect(requests).toEqual([])
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('a wide table scrolls across while the Markdown sheet scrolls down', async ({
  tangent,
}, info) => {
  const columns = Array.from({ length: 12 }, (_, i) => i + 1)
  const wide = [columns.map((n) => `Week ${n}`).join('|'), '---|'.repeat(12), columns.join('|')]
  const source = info.outputPath('weeks.md')
  writeFileSync(
    source,
    ['Month | Total\n--- | ---:\nJan | 1,203', wide.join('\n'), 'End of week.\n'.repeat(32)].join(
      '\n\n',
    ),
  )
  const { app, page } = await tangent.launch()
  await attachMarkdown(page, 'Weekly totals', source)
  const dialog = page.getByRole('dialog')
  const sheet = dialog.locator('.preview-content')
  const tables = dialog.getByRole('table')
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme })
    if (colorScheme === 'light') {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(840, 520))
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(840)
    }
    await page.getByRole('button', { name: 'Preview weeks.md' }).click()
    await expect(tables).toHaveCount(2)
    await expect(tables.last().getByRole('columnheader')).toHaveCount(12)
    await expect(tables.first().getByRole('cell').last()).toHaveCSS('text-align', 'right')
    await expect(dialog).toBeInViewport({ ratio: 1 })
    expect(await sheet.evaluate((el) => el.scrollWidth === el.clientWidth)).toBe(true)
    await tables.last().getByRole('columnheader').first().hover()
    await page.mouse.wheel(80, 0)
    const offsets = () =>
      tables.evaluateAll((items) => items.map((el) => el.parentElement?.scrollLeft))
    await expect.poll(offsets).toEqual([0, 80])
    await page.mouse.wheel(0, 65)
    await expect.poll(() => sheet.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    expect(await offsets()).toEqual([0, 80])
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
})
