/** Drive the real board editor, native menu and save channel with hidden fake-agent windows. */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { test } from './app'

const editor = (page: Page) => page.getByRole('textbox', { name: 'Board instructions' })
const toggle = (page: Page) => page.getByRole('button', { name: 'Path panel', exact: true })

test('instructions own keyboard, paste and undo while leaving the selected block alone', async ({
  tangent,
}, info) => {
  const { page, app } = await tangent.launch()
  const field = editor(page)
  await expect(toggle(page)).toHaveAttribute('title', 'Path panel and board instructions (P)')
  await page.keyboard.press('p')
  await expect(field).toHaveAccessibleDescription('Added to every new run on this board.')
  await expect(field).not.toBeFocused()
  await expect(field).toHaveValue('')
  await page.screenshot({ path: info.outputPath('no-selection.png') })
  await page.mouse.dblclick(420, 160)
  await page.getByRole('textbox', { name: 'Block text' }).fill('One question')
  await field.click()
  await page.keyboard.type('pcahv?')
  await page.keyboard.press('Enter')
  await page.keyboard.type('# Literal')
  const text = 'pcahv?\n# Literal'
  await expect(field).toHaveValue(text)
  await field.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
  await expect(field).toBeFocused()
  for (const key of ['Meta+Enter', 'Meta+y', 'Shift+Equal', 'Meta+a'])
    await page.keyboard.press(key)
  expect(
    await field.evaluate((el: HTMLTextAreaElement) =>
      el.value.slice(el.selectionStart, el.selectionEnd),
    ),
  ).toBe(`${text}+`)
  await page.keyboard.press('Delete')
  await expect(field).toHaveValue('')
  await page.keyboard.insertText(text)
  await field.evaluate((el) => {
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File(['fake'], 'image.png', { type: 'image/png' }))
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    )
  })
  await field.drop({
    files: { name: 'file.txt', mimeType: 'text/plain', buffer: Buffer.from('file') },
  })
  await expect(field).toHaveValue(text)
  await expect(page.getByLabel('Zoom')).toHaveText('100%')
  await expect(page.locator('.path-list')).toContainText('One question')
  await expect(page.locator('.run-card')).toHaveCount(0)
  await page.keyboard.press('Meta+z')
  await expect(field).toHaveValue('')
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.block')).toHaveText('One question')
  await page.keyboard.press('Shift+Meta+z')
  await expect(field).toHaveValue(text)
  await page.keyboard.press('Shift+Tab')
  const clear = page.getByRole('button', { name: 'Clear board instructions' })
  await expect(clear).toBeFocused()
  await page.keyboard.press('p')
  await page.keyboard.press('Enter')
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('')
  for (const action of ['Undo', 'Redo']) {
    await app.evaluate(({ Menu }, action) => {
      const edit = Menu.getApplicationMenu()?.items.find((item) => item.label === 'Edit')
      edit?.submenu?.items.find((item) => item.label === action)?.click()
    }, action)
    await expect(field).toHaveValue(action === 'Undo' ? text : '')
  }
  await field.fill('Answer in two sentences.')
  await page.keyboard.press('Escape')
  await expect(field).not.toBeFocused()
  await page.keyboard.press('p')
  await expect(field).toHaveCount(0)
  await toggle(page).click()
  await expect(field).toHaveValue('Answer in two sentences.')
  const hand = page.getByRole('button', { name: 'Hand', exact: true })
  await hand.click()
  await field.focus()
  await expect(hand).toHaveAttribute('aria-pressed', 'true')
  await tangent.quit()
  expect(tangent.read()).toMatchObject({
    instructions: 'Answer in two sentences.',
    runs: [],
    blocks: [{ text: 'One question', files: [] }],
  })
})

test('each board owns the latest edit through a switch, immediate quit and relaunch', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await toggle(page).click()
  await editor(page).fill('First\n  with indentation\n')
  await page.keyboard.press('Meta+n')
  const name = page.getByRole('textbox', { name: 'Board name' })
  await name.fill('Second')
  await name.press('Enter')
  await toggle(page).click()
  await expect(editor(page)).toHaveValue('')
  await editor(page).fill('Other instructions')
  await page.getByRole('button', { name: 'Untitled', exact: true }).click()
  await toggle(page).click()
  await editor(page).press('Meta+z')
  await expect(editor(page)).toHaveValue('First\n  with indentation\n')
  await editor(page).fill('Last keystroke')
  await tangent.quit()
  const { page: next } = await tangent.launch()
  await toggle(next).click()
  await expect(editor(next)).toHaveValue('Last keystroke')
  await next.getByRole('button', { name: 'Second', exact: true }).click()
  await toggle(next).click()
  await expect(editor(next)).toHaveValue('Other instructions')
  await next.getByRole('button', { name: 'Clear board instructions' }).click()
  await tangent.quit()
  const { page: cleared } = await tangent.launch()
  await toggle(cleared).click()
  await expect(editor(cleared)).toHaveValue('')
})

test('a failed launch flush keeps edits in memory and a retry uses the current revision', async ({
  tangent,
}) => {
  const { page, app } = await tangent.launch()
  await toggle(page).click()
  await page.mouse.dblclick(380, 170)
  await page.getByRole('textbox', { name: 'Block text' }).fill('Where is it?')
  await editor(page).click()
  await expect.poll(() => tangent.read().blocks.length).toBe(1)
  const directory = join(tangent.boards, tangent.read().id)
  const file = join(directory, 'board.json')
  const original = readFileSync(file)
  // Simulate a broken external replacement during debounce. Always restore
  // the file so even an assertion failure can close this hidden window.
  writeFileSync(file, '{')
  try {
    await editor(page).fill('First attempt')
    await page.locator('.run-bar .run').click()
    await expect(page.locator('.run-card')).toContainText('board.json')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close())
    await expect(page.getByText(/Unable to save this board/)).toBeVisible()
    await expect(editor(page)).toHaveValue('First attempt')
    expect(readdirSync(join(directory, 'runs'))).toEqual([])
  } finally {
    writeFileSync(file, original)
  }
  await editor(page).fill('Revised')
  await page.getByRole('button', { name: 'Run again' }).click()
  await expect(page.locator('.block[data-author="ai"]')).toHaveCount(1)
  await tangent.quit()
  expect(tangent.read().runs).toMatchObject([
    { status: 'cancelled', instructionsRev: 1 },
    { status: 'done', instructionsRev: 2 },
  ])
})

test('an arriving answer leaves the instruction caret and focused undo intact', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await toggle(page).click()
  await page.mouse.dblclick(386, 130)
  await page.getByRole('textbox', { name: 'Block text' }).fill('Which route?')
  const field = editor(page)
  await field.fill('Use miles')
  await page.locator('.run-bar .run').click()
  await field.fill('Use metres')
  await field.press('ArrowLeft')
  const answer = page.locator('.block[data-author="ai"]')
  await expect(answer).toBeVisible()
  await expect(field).toBeFocused()
  expect(await field.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(9)
  await page.keyboard.press('Meta+z')
  await expect(field).toHaveValue('Use metres')
  await expect(answer).toBeVisible()
  await answer.click()
  await expect(field).toHaveValue('Use metres')
  await page.locator('.block[data-author="user"]').click({ modifiers: ['Shift'] })
  await expect(page.locator('.path-empty')).toContainText('2 blocks selected')
  await expect(field).toHaveValue('Use metres')
  await page.keyboard.press('Meta+g')
  await page.locator('.group-card').click()
  await expect(page.locator('.path-empty')).toBeVisible()
  await field.fill('Use kilometres')
  await tangent.quit()
  expect(tangent.read()).toMatchObject({
    instructionsRev: 3,
    runs: [{ status: 'done', instructionsRev: 1 }],
  })
})
