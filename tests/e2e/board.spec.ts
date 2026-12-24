import { mkdirSync, writeFileSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { invalidBoards, note } from '../fixtures'
import { test, drag } from './app'

test('C, type, drag, quit immediately and restore the text and position', async ({
  tangent,
}, info) => {
  const { page } = await tangent.launch()
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await page.keyboard.press('c')
  await page.mouse.click(864, 396)
  const field = page.getByRole('textbox')
  await expect(field).toBeFocused()
  await page.keyboard.type(note.text)
  await expect(field).toHaveValue(note.text)
  await page.screenshot({ path: info.outputPath('editing.png') })
  await page.keyboard.press('Escape')
  const block = page.locator('.block')
  await expect(block).toHaveText(note.text)
  await expect(block).toHaveCSS('border-radius', '4px')
  expect(await block.boundingBox()).toMatchObject({ x: 864, y: 396, width: 264, height: 46 })
  await drag(page, 900, 410, -130, 64)
  await expect.poll(() => block.boundingBox()).toMatchObject({ x: 734, y: 460 })
  await tangent.quit()
  expect(tangent.read().blocks).toMatchObject([{ text: note.text, x: 518, y: 412 }])

  const reopened = await tangent.launch()
  const restored = reopened.page.locator('.block')
  await expect(restored).toHaveText(note.text)
  expect(await restored.boundingBox()).toMatchObject({ x: 734, y: 460 })
  await reopened.page.keyboard.press('Meta+z')
  await expect(restored).toHaveCount(1)
})

test('double-click, multiline editing, deletion, undo and redo with keys and menu', async ({
  tangent,
}) => {
  const { page, app } = await tangent.launch()
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await page.mouse.dblclick(420, 210)
  const field = page.getByRole('textbox')
  await expect(field).toBeFocused()
  await page.keyboard.type('c is plain text')
  await page.keyboard.press('Enter')
  await page.keyboard.type('a second line')
  expect((await page.locator('.block').boundingBox())?.height).toBeGreaterThan(46)
  await page.keyboard.press('Escape')
  const block = page.locator('.block')
  await drag(page, 460, 230, 80, 70)
  await expect.poll(() => block.boundingBox()).toMatchObject({ x: 500, y: 280 })
  await page.keyboard.press('Backspace')
  await expect(block).toHaveCount(0)
  await page.keyboard.press('Meta+z')
  await expect(block).toHaveText('c is plain text a second line')
  await page.keyboard.press('Meta+z')
  await expect.poll(() => block.boundingBox()).toMatchObject({ x: 420, y: 210 })
  await page.keyboard.press('Meta+z')
  await expect(block).toHaveText('')
  await page.keyboard.press('Meta+z')
  await expect(block).toHaveCount(0)
  await page.keyboard.press('Shift+Meta+z')
  await expect(block).toHaveCount(1)
  await page.keyboard.press('Shift+Meta+z')
  await expect(block).toHaveText('c is plain text a second line')

  async function menu(action: string) {
    await app.evaluate(({ Menu }, action) => {
      const edit = Menu.getApplicationMenu()?.items.find((item) => item.label === 'Edit')
      const item = edit?.submenu?.items.find((item) => item.label === action)
      if (!item) throw new Error('Missing menu item')
      item.click()
    }, action)
  }
  await menu('Undo')
  await expect(block).toHaveText('')
  await menu('Redo')
  await expect(block).toHaveText('c is plain text a second line')
  await block.dblclick()
  await expect(field).toBeFocused()
  await field.fill('changed')
  await page.keyboard.press('Meta+z')
  await expect(field).toHaveValue('c is plain text\na second line')
  await page.keyboard.press('Escape')
  await block.click()
  await page.keyboard.press('Delete')
  await expect(block).toHaveCount(0)
})

test('editing in the middle keeps the caret and leaves the other block alone', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  const field = page.getByRole('textbox')
  for (const [y, text] of [
    [220, 'What is life?'],
    [380, 'Is a virus alive?'],
  ] as const) {
    await page.keyboard.press('c')
    await page.mouse.click(500, y)
    await expect(field).toBeFocused()
    await page.keyboard.type(text)
    await page.keyboard.press('Escape')
  }
  await page.getByText('What is life?', { exact: true }).dblclick()
  await expect(field).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type(' like on Venus')
  await expect(field).toHaveValue('What is life like on Venus?')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.block')).toHaveText(['What is life?', 'Is a virus alive?'])
  await page.keyboard.press('Shift+Meta+z')
  await expect(page.locator('.block')).toHaveText([
    'What is life like on Venus?',
    'Is a virus alive?',
  ])
  await tangent.quit()
  expect(tangent.read().blocks.map((block) => block.text)).toEqual([
    'What is life like on Venus?',
    'Is a virus alive?',
  ])
})

test('scroll, Space drag, Cmd wheel and pinch change the saved view and preserve placement', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await page.mouse.move(550, 350)
  await page.mouse.wheel(24, 42)
  await expect.poll(() => tangent.read().view).toEqual({ x: -24, y: -42, zoom: 1 })
  await page.keyboard.down('Space')
  await drag(page, 550, 350, 100, 80)
  await page.keyboard.up('Space')
  await expect.poll(() => tangent.read().view).toEqual({ x: 76, y: 38, zoom: 1 })
  await page.keyboard.press('Meta+z')
  await expect.poll(() => tangent.read().view).toEqual({ x: -24, y: -42, zoom: 1 })
  await page.keyboard.press('Shift+Meta+z')
  await expect.poll(() => tangent.read().view).toEqual({ x: 76, y: 38, zoom: 1 })
  await page.keyboard.down('Meta')
  await page.mouse.wheel(0, -120)
  await page.keyboard.up('Meta')
  await expect.poll(() => tangent.read().view.zoom).toBeGreaterThan(1)
  const zoom = tangent.read().view.zoom
  // Chromium reports macOS trackpad pinch as a wheel with the control modifier.
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, 10)
  await page.keyboard.up('Control')
  await expect.poll(() => tangent.read().view.zoom).toBeLessThan(zoom)
  const view = tangent.read().view
  await page.getByRole('button', { name: 'Block', exact: true }).click()
  await page.mouse.click(500, 320)
  await expect(page.getByRole('textbox')).toBeFocused()
  await page.keyboard.type('zoomed')
  await tangent.quit()
  expect(tangent.read().view).toEqual(view)
  const reopened = await tangent.launch()
  const block = reopened.page.locator('.block')
  await expect(block).toHaveText('zoomed')
  const bounds = await block.boundingBox()
  expect(bounds?.x).toBeCloseTo(500, 0)
  expect(bounds?.y).toBeCloseTo(320, 0)
})

test('the Mac shell uses local fonts, native menus, a narrow bridge and an isolated renderer', async ({
  tangent,
}) => {
  const { app, page } = await tangent.launch()
  await expect(page).toHaveTitle('Tangent')
  await expect(page.locator('aside')).toHaveCSS('width', '216px')
  await expect(page.locator('header')).toHaveCSS('height', '48px')
  const details = await app.evaluate(({ app, Menu, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    return {
      name: app.name,
      menu: Menu.getApplicationMenu()?.items.map((item) => item.label),
      lights: win?.getWindowButtonPosition(),
      version: process.versions.node,
    }
  })
  console.log('Shell', details)
  expect(details.name).toBe('Tangent')
  expect(details.menu).toEqual(['Tangent', 'File', 'Edit', 'View', 'Window'])
  expect(details.lights).toEqual({ x: 18, y: 18 })
  const [major = 0, minor = 0] = details.version.split('.').map(Number)
  expect(major > 22 || (major === 22 && minor >= 13)).toBe(true)
  expect(
    await page.evaluate(async () => {
      await document.fonts.ready
      return {
        node: 'require' in window || 'process' in window,
        isolated: !('ipcRenderer' in window) && Object.isFrozen(window.tangent),
        fonts: ['Geist Variable', 'Geist Mono Variable'].every((family) =>
          [...document.fonts].some(
            (face) => face.family.includes(family) && face.status === 'loaded',
          ),
        ),
      }
    }),
  ).toEqual({ node: false, isolated: true, fonts: true })
})

for (const { name, value, message } of invalidBoards) {
  test(`a board with a bad ${name} stays untouched`, async ({ tangent }) => {
    const folder = join(tangent.boards, 'broken')
    mkdirSync(folder, { recursive: true })
    const file = join(folder, 'board.json')
    const json = JSON.stringify(value)
    writeFileSync(file, json)
    const before = statSync(file)
    const { page } = await tangent.launch()
    await expect(page.getByRole('alert')).toContainText(message)
    await expect(page.locator('.react-flow')).toHaveCount(0)
    await tangent.quit()
    expect(readFileSync(file, 'utf8')).toBe(json)
    expect(statSync(file).mtimeMs).toBe(before.mtimeMs)
  })
}
