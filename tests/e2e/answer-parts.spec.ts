/** Hidden canvas gestures, preview, clipboard and persisted mode for a
 * multi-card answer. Only the temporary Electron process sees clipboard data. */
import { expect, type Page } from '@playwright/test'
import { apply } from '../../src/board-document'
import { dozen, next, source, trip } from '../answer-fixture'
import { copyPath, seed, test } from './app'

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
async function draw(page: Page, target?: string) {
  const answer = node(page, source)
  await answer.hover()
  await answer.locator('.arrow-dot.react-flow__handle-right').hover()
  await page.mouse.down()
  const box = target ? await node(page, target).boundingBox() : { x: 1060, y: 510 }
  if (!box) throw Error('No arrow target')
  await page.mouse.move(box.x + 16, box.y + 16, { steps: 10 })
  await expect(page.getByText('Release to connect')).toBeVisible()
  await page.mouse.up()
}

test('drag to a question, preview the whole answer, copy, switch, undo and reopen', async ({
  tangent,
}, info) => {
  seed(tangent.boards, trip())
  const { page, app } = await tangent.launch()
  await draw(page, next.id)
  await node(page, next.id).click()
  const lit = page.locator('.react-flow__node.on-path')
  await expect(lit).toHaveCount(6)
  await expect(page.getByText('+3 sent')).toBeVisible()
  await page.keyboard.press('p')
  const messages = ['Compare two walks', 'Two routes', 'Ridge', 'Summit', 'Valley', next.text]
  await expect(page.locator('.path-text')).toHaveText(messages)
  const whole = page.getByRole('button', { name: 'Whole answer', exact: true })
  await expect(whole).toHaveAttribute('aria-pressed', 'true')
  await page.screenshot({ scale: 'css', path: info.outputPath('whole.png') })
  const json = messages
    .map((message, i) =>
      JSON.stringify({ id: i + 1, type: i === 0 || i === 5 ? 'user' : 'ai', message }),
    )
    .join('\n')
  expect(await copyPath(page, app)).toBe(json)
  await page.getByRole('button', { name: 'This card only', exact: true }).click()
  await expect(page.locator('.path-text')).toHaveText([
    'Compare two walks',
    'Two routes',
    next.text,
  ])
  await expect(lit).toHaveCount(3)
  await expect(page.getByText('+3 sent')).toHaveCount(0)
  await expect(page.getByText(/saved session/)).toBeVisible()
  await page.screenshot({ scale: 'css', path: info.outputPath('card.png') })
  await page.keyboard.press('Meta+z')
  await expect(whole).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Shift+Meta+z')
  await expect(whole).toHaveAttribute('aria-pressed', 'false')
  await whole.click()
  await tangent.quit()
  const saved = tangent.read()
  expect(saved.arrows.at(-1)).toMatchObject({ from: source, to: next.id, parts: true })
  const reopened = await tangent.launch()
  await node(reopened.page, next.id).click()
  await reopened.page.keyboard.press('p')
  await expect(reopened.page.locator('.path-text')).toHaveText(messages)
})

test('Tab and dropping on empty canvas each create an independent whole-answer arrow', async ({
  tangent,
}) => {
  seed(tangent.boards, trip())
  const { page } = await tangent.launch()
  await node(page, source).click()
  await page.keyboard.press('Tab')
  const editor = page.getByRole('textbox', { name: 'Block text' })
  await editor.fill('First question')
  await page.keyboard.press('Escape')
  await expect(page.getByText('+3 sent')).toBeVisible()
  await draw(page)
  await editor.fill('Second question')
  await page.keyboard.press('Escape')
  await page.keyboard.press('p')
  await expect(page.locator('.path-text')).toHaveText([
    'Compare two walks',
    'Two routes',
    'Ridge',
    'Summit',
    'Valley',
    'Second question',
  ])
  await tangent.quit()
  const { arrows } = tangent.read()
  expect(arrows.filter((a) => a.parts).map((a) => a.from)).toEqual([source, source])
})

test('fallback is visible, an explicit cycle is refused and undo removes the connection', async ({
  tangent,
}, info) => {
  const board = apply(trip(), {
    type: 'connect',
    arrow: { id: 'back', from: next.id, to: `${source}.2` },
  }).board
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await draw(page, next.id)
  const status = page.locator('section [role="status"]')
  await expect(status).toHaveText(/Connected this card only.*loop/)
  await node(page, next.id).click()
  await page.keyboard.press('p')
  const whole = page.getByRole('button', { name: 'Whole answer' })
  await whole.click()
  await expect(status).toHaveText(/would create a loop.*still sends/)
  await expect(whole).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.path-text')).toHaveCount(3)
  await page.screenshot({ scale: 'css', path: info.outputPath('loop.png') })
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.path-text')).toHaveCount(1)
  await tangent.quit()
  expect(tangent.read().arrows).toEqual(board.arrows)
})

test('select a legacy arrow directly to change its mode, then delete and restore just that arrow', async ({
  tangent,
}, info) => {
  const arrow = { id: 'legacy', from: source, to: next.id }
  seed(tangent.boards, apply(trip(), { type: 'connect', arrow }).board)
  const { page } = await tangent.launch()
  const path = page.locator('.react-flow__edge[data-id="legacy"] .react-flow__edge-path')
  await expect(path).toBeVisible()
  const point = await path.evaluate((element) => {
    const line = element as SVGPathElement
    const matrix = line.getScreenCTM()
    if (!matrix) throw new Error('Missing transform')
    const { x, y } = line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(matrix)
    return { x, y }
  })
  await page.mouse.click(point.x, point.y)
  await expect(page.getByRole('button', { name: 'This card only' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.getByRole('button', { name: 'Whole answer' }).click()
  await expect(page.getByText('+3 sent')).toBeVisible()
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
  await page.screenshot({ scale: 'css', path: info.outputPath('selected-arrow.png') })
  await page.keyboard.press('Backspace')
  await expect(path).toHaveCount(0)
  await page.keyboard.press('Meta+z')
  await expect(path).toBeVisible()
  await tangent.quit()
  expect(tangent.read().arrows.at(-1)).toEqual({ ...arrow, parts: true })
})

test('collapsed parts remain in the path and the selector stays reachable on a long answer', async ({
  tangent,
}, info) => {
  const board = trip(dozen)
  const grouped = apply(board, {
    type: 'group',
    id: 'g',
    blockIds: board.blocks.slice(3).map((b) => b.id),
  }).board
  seed(
    tangent.boards,
    apply(grouped, { type: 'connect', arrow: { id: 'older', from: source, to: next.id } }).board,
  )
  const { page } = await tangent.launch()
  await node(page, next.id).click()
  await page.keyboard.press('p')
  const whole = page.getByRole('button', { name: 'Whole answer' })
  await whole.click()
  await expect(page.locator('.path-text')).toHaveCount(14)
  await expect(page.locator('.path-files')).toHaveText('map.txt')
  await expect(page.locator('.on-path .group-card')).toHaveCount(1)
  await expect(page.getByText('+11 sent')).toBeVisible()
  await expect(whole).toBeInViewport()
  await expect(page.locator('.path-message[aria-current]')).toBeInViewport()
  await page.screenshot({ scale: 'css', path: info.outputPath('group.png') })
})

test('a second route through the grandchild leaves just one extra part on the answer arrow', async ({
  tangent,
}) => {
  const board = apply(trip(), {
    type: 'batch',
    commands: [
      { type: 'connect', arrow: { id: 'root', from: source, to: next.id, parts: true } },
      { type: 'connect', arrow: { id: 'also', from: `${source}.2`, to: next.id } },
    ],
  }).board
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await node(page, next.id).click()
  await expect(page.getByText('+1 sent')).toBeVisible()
  await page.keyboard.press('p')
  await expect(page.locator('.path-text')).toHaveCount(6)
  await page.getByRole('button', { name: 'This card only' }).click()
  await expect(page.locator('.path-text')).toHaveText([
    'Compare two walks',
    'Two routes',
    'Ridge',
    'Summit',
    next.text,
  ])
})
