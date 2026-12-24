/** Exercise the user-visible start decision through hidden Electron and the
 * scripted adapter, including the loss of its in-memory saves on relaunch. */
import { expect, type Page } from '@playwright/test'
import { BoardStore } from '../../src/board-store'
import { example, note } from '../fixtures'
import { test } from './app'

const answer = '.block[data-author="ai"]'
const prompt = '.block[data-author="user"]'

async function begin(page: Page) {
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await page.mouse.dblclick(390, 115)
  const input = page.getByRole('textbox', { name: 'Block text' })
  await expect(input).toBeFocused()
  await input.fill('How do cells divide?')
  await page.keyboard.press('Escape')
  await expect(page.locator('.run-origin')).toContainText('from canvas text · first run')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator(answer)).toHaveCount(1)
  await expect(page.locator(answer)).toContainText('From canvas text · 1 block')
  await page.locator(answer).click()
  await page.keyboard.press('Tab')
  await expect(input).toBeFocused()
  await input.fill('What happens next?')
  await page.keyboard.press('Escape')
  await expect(page.locator('.run-origin')).toContainText('May continue')
}

test('preview by agent, continue, edit above and navigate to the changed source without rerunning', async ({
  tangent,
}, info) => {
  const { page } = await tangent.launch()
  await begin(page)
  const codex = page.locator('.run-bar button[data-agent="codex"]')
  await codex.click()
  expect(await codex.evaluate((button) => getComputedStyle(button, '::after').visibility)).toBe(
    'visible',
  )
  await page.keyboard.press('p')
  for (const selector of ['.run-origin', '.path-starts']) {
    const preview = page.locator(selector)
    await expect(preview).toContainText('May continue · checked at launch')
    await expect(preview).toContainText('starts from canvas text · different agent')
  }
  await page.screenshot({ path: info.outputPath('choose.png') })
  await page.keyboard.press('p')
  await codex.click()
  await page.locator('.run-bar .run').click()
  await expect(page.locator('.run-card')).toContainText('Continues its conversation')
  await page.screenshot({ path: info.outputPath('fork.png') })
  await expect(page.locator(answer)).toHaveCount(2)
  await expect(page.locator(answer).last()).toContainText('Continues its conversation')
  await page.locator(prompt).first().dblclick()
  await page.getByRole('textbox', { name: 'Block text' }).fill('Revised question')
  await page.keyboard.press('Escape')
  const changed = page.getByRole('button', { name: 'Changed above · Revised question' })
  await expect(changed).toHaveCount(2)
  await expect(changed.last()).toHaveAttribute('title', 'Revised question')
  await page.locator(prompt).last().click()
  await expect(page.locator('.run-origin')).toContainText('from canvas text · edited above')
  const preview = await page.locator('.run-origin').boundingBox()
  const label = await changed.last().boundingBox()
  if (!preview || !label) throw new Error('Missing rerun preview or change link')
  expect(preview.x).toBeGreaterThan(label.x + label.width)
  await page.screenshot({ path: info.outputPath('changed.png') })
  await changed.last().click()
  await expect(page.locator('.block[data-selected="true"]')).toHaveText('Revised question')
  await expect(page.locator('.run-card')).toHaveCount(0)
  await tangent.quit()
  const board = tangent.read()
  expect(board.runs).toHaveLength(2)
  expect(board.runs[1]).toMatchObject({
    start: 'continued',
    parentRunId: board.runs[0]?.id,
    status: 'done',
    inputs: board.blocks.slice(0, 3).map(({ id }) => ({ blockId: id, rev: 1 })),
  })
  const next = (await tangent.launch()).page
  await expect(next.locator('.changed-above')).toHaveCount(2)
  await expect(next.locator(answer).last()).toContainText('Continues its conversation')
})

test('a lost save after relaunch changes the placeholder, answer and record to fresh', async ({
  tangent,
}) => {
  await begin((await tangent.launch()).page)
  await tangent.quit()
  const { page } = await tangent.launch()
  await page.locator(prompt).last().click()
  await expect(page.locator('.run-origin')).toContainText('May continue')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-card')).toContainText('From canvas text · save missing')
  await expect(page.locator(answer).last()).toContainText('From canvas text · save missing')
  await tangent.quit()
  const child = tangent.read().runs[1]
  expect(child).toMatchObject({ status: 'done', start: 'fresh', startReason: 'save missing' })
  expect(child?.inputs).toHaveLength(3)
  expect(child?.parentRunId).toBeUndefined()
})

test('the mark reveals an upstream change inside a collapsed, offscreen group', async ({
  tangent,
}) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const board = store.create()
  const ai = example.blocks[1]
  if (!ai) throw new Error('Missing fixture')
  store.save({
    ...board,
    blocks: [
      { ...note, text: 'Changed source', rev: 2, x: 4000, y: 300 },
      { ...note, id: 'other', x: 4000, y: 450 },
      { ...ai, files: [], x: 120, y: 160 },
    ],
    groups: [{ id: 'g', title: 'Hidden', collapsed: true, blockIds: [note.id, 'other'] }],
    arrows: example.arrows,
    runs: example.runs,
  })
  store.flush()
  const { page } = await tangent.launch()
  await page.getByRole('button', { name: 'Changed above · Changed source' }).click()
  const selected = page.locator('.block[data-selected="true"]')
  await expect(selected).toHaveText('Changed source')
  await expect(selected).toBeInViewport()
})

test('an instruction edit changes both previews and keeps a compact path usable', async ({
  tangent,
}, info) => {
  const { page, app } = await tangent.launch()
  await begin(page)
  for (const agent of ['codex', 'agy'])
    await page.locator(`.run-bar button[data-agent="${agent}"]`).click()
  await page.keyboard.press('p')
  const field = page.getByRole('textbox', { name: 'Board instructions' })
  const starts = page.locator('.path-starts')
  await expect(starts).toContainText('May continue')
  const list = page.locator('.path-list')
  const selected = list.locator('[aria-current]')
  await page.emulateMedia({ colorScheme: 'light' })
  await field.fill('Use a simple analogy.\nDefine technical terms.')
  for (const preview of [starts, page.locator('.run-origin')]) {
    await expect(preview.locator('[data-agent="claude"]')).toContainText(
      'starts from canvas text · board instructions changed',
    )
    await expect(preview.locator('[data-agent="codex"]')).toContainText(
      'starts from canvas text · different agent',
    )
    await expect(preview.locator('[data-agent="agy"]')).toContainText(
      'starts from canvas text · different agent',
    )
  }
  await expect(page.locator('.changed-above')).toHaveCount(0)
  await expect(page.locator('.path-summary')).toContainText('3 blocks')
  await expect(page.getByText('Path only', { exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('selected-light.png') })

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(840, 520))
  await page.emulateMedia({ colorScheme: 'dark' })
  await field.press('Escape')
  await page.keyboard.press('Shift+1')
  await expect(page.getByLabel('Zoom')).not.toHaveText('100%')
  await field.fill(
    `Use a simple analogy.\nDefine technical terms.\nKeep it brief.\n${'x'.repeat(800)}`,
  )
  await field.press('Meta+ArrowUp')
  await expect(field).toHaveCSS('height', '78px')
  await expect(page.locator('.path-panel')).toHaveCSS('width', '288px')
  await expect(page.getByRole('region', { name: 'Canvas' })).toHaveCSS('width', '336px')
  await expect(page.getByRole('button', { name: 'Copy as JSON' })).toBeInViewport({ ratio: 1 })
  await expect(selected).toBeInViewport({ ratio: 1 })
  expect(await list.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(88)
  expect(await starts.evaluate((el) => el.clientHeight)).toBeLessThanOrEqual(160)
  for (const region of [list, field, starts, page.locator('.path-panel')])
    expect(await region.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  for (const region of [field, list])
    expect(await region.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await page.screenshot({ path: info.outputPath('compact-dark.png') })
  await list.evaluate((el) => {
    el.scrollTop = 0
  })
  // Remove a wrapped prediction to resize the list while reading the first
  // message. Even at the new height the list must still be scrollable.
  const height = await list.evaluate((el) => el.clientHeight)
  await page.locator('.run-bar button[data-agent="codex"]').press('Enter')
  await expect.poll(() => list.evaluate((el) => el.clientHeight)).toBeGreaterThan(height)
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await expect(list).toHaveJSProperty('scrollTop', 0)
})
