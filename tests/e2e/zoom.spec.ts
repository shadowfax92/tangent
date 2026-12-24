/** Frame the rendered selection in the usable canvas, including after virtualization. */
import { expect, type Locator } from '@playwright/test'
import { BoardStore } from '../../src/board-store'
import { note } from '../fixtures'
import { test } from './app'
import { weeklyTotals } from './markdown'

function overview(root: string) {
  const store = new BoardStore(root, (error) => {
    throw error
  })
  const board = store.create()
  store.save({
    ...board,
    view: { x: 60, y: 80, zoom: 0.4 },
    blocks: [
      { ...note, x: 100, y: 120, text: 'What makes a place walkable?' },
      {
        ...note,
        id: 'steps',
        title: 'Walk the route',
        x: 520,
        y: 380,
        text: [
          'Start at the library.',
          'Walk to the playground.',
          'Time the crossing at Oak St.',
          'Find a shaded bench.',
          'Check the curb ramps.',
          'Count the drinking fountains.',
          'Follow the signs to the lake.',
          'Try the footbridge.',
          'Walk back at dusk.',
          'Mark the unlit paths.',
        ].join('\n'),
      },
      { ...note, id: 'one', text: 'Short trips', x: 1200, y: 380 },
      { ...note, id: 'two', text: 'Transit', x: 3000, y: 1500 },
      { ...note, id: 'far', x: 2200, y: 800, text: 'How far is the nearest park?' },
    ],
    groups: [{ id: 'trips', title: 'Other journeys', collapsed: true, blockIds: ['one', 'two'] }],
    arrows: [
      { id: 'walk', from: note.id, to: 'steps' },
      { id: 'other', from: note.id, to: 'one' },
      { id: 'compare', from: 'steps', to: 'far' },
    ],
  })
  store.flush()
  store.rename(board.id, 'Walking to the park')
}

async function expectFramed(targets: Locator, count: number) {
  await expect(targets).toHaveCount(count)
  await expect
    .poll(() =>
      targets.evaluateAll((elements) => {
        const canvas = document.querySelector('section')?.getBoundingClientRect()
        if (!canvas) return
        const rects = elements.map((el) => el.getBoundingClientRect())
        const left = Math.min(...rects.map((r) => r.left)) - canvas.left
        const top = Math.min(...rects.map((r) => r.top)) - canvas.top
        const right = canvas.right - Math.max(...rects.map((r) => r.right))
        const bottom = canvas.bottom - Math.max(...rects.map((r) => r.bottom))
        return {
          centered: Math.abs(left - right) < 4 && Math.abs(top - bottom) < 4,
          padded: Math.min(left, right, top, bottom) > 24,
        }
      }),
    )
    .toEqual({ centered: true, padded: true })
}

test('Shift+2 centers a small selection at maximum zoom and persists only the view', async ({
  tangent,
}, info) => {
  overview(tangent.boards)
  const before = tangent.read()
  const { page } = await tangent.launch()
  const selected = page.locator('.block[data-selected="true"]')
  await page.getByText('What makes a place walkable?').click()
  await page.mouse.move(120, 480)
  await page.screenshot({ scale: 'css', path: info.outputPath('before.png') })
  await page.keyboard.press('Shift+Digit2')
  await expect(page.getByLabel('Zoom')).toHaveText('400%')
  await expectFramed(selected, 1)
  await page.screenshot({ scale: 'css', path: info.outputPath('after.png') })
  await tangent.quit()
  const saved = tangent.read()
  expect(saved.view.zoom).toBe(4)
  expect(saved).toEqual({ ...before, view: saved.view })
  const next = await tangent.launch()
  await expectFramed(next.page.locator('[data-id="question"] .block'), 1)
})

test('a collapsed branch fits as a card, alone or with a block beside Path', async ({
  tangent,
}) => {
  overview(tangent.boards)
  const { page } = await tangent.launch()
  const card = page.locator('.group-card')
  await card.click()
  await page.getByText('Walk the route').click({ modifiers: ['Shift'] })
  await page.keyboard.press('p')
  await expect(page.locator('.path-panel')).toBeVisible()
  await page.keyboard.press('Shift+2')
  await expectFramed(page.locator('.react-flow__node.selected'), 2)
  await expect(card).toHaveAttribute('data-compact', 'false')
  await card.click()
  await page.keyboard.press('Shift+2')
  await expectFramed(page.locator('.react-flow__node.selected .group-card'), 1)
  await expect(card).toHaveCSS('width', '230px')
  await tangent.quit()
  expect(tangent.read().groups[0]?.collapsed).toBe(true)
})

test('Fit selection centers the full note after its label scrolls offscreen with Path open', async ({
  tangent,
}, info) => {
  overview(tangent.boards)
  const { page } = await tangent.launch()
  const steps = page.locator('[data-id="steps"] .block')
  await steps.click()
  await page.keyboard.press('p')
  await expect(page.locator('.path-panel')).toBeVisible()
  await page.mouse.move(600, 370)
  await page.screenshot({ scale: 'css', path: info.outputPath('path-before.png') })
  await page.mouse.wheel(0, 900)
  await expect(steps).toHaveCount(0)
  await page.getByLabel('Zoom').click()
  const fit = page.getByRole('button', { name: /Fit selection/ })
  await expect(fit).toContainText('⇧2')
  await page.screenshot({ scale: 'css', path: info.outputPath('zoom-menu.png') })
  await fit.click()
  await expect(steps).toHaveAttribute('data-selected', 'true')
  await expect(steps).toContainText('Mark the unlit paths.')
  await expectFramed(steps, 1)
  expect((await steps.boundingBox())?.height).toBeGreaterThan(680)
  await page.screenshot({ scale: 'css', path: info.outputPath('path.png') })
})

test('Shift+1 and Cmd+1 both frame the whole board, zoom steps preserve the selection', async ({
  tangent,
}) => {
  overview(tangent.boards)
  const { page } = await tangent.launch()
  const zoom = page.getByLabel('Zoom')
  await page.locator('.group-card').click()
  await page.keyboard.press('Meta+0')
  await expect(zoom).toHaveText('100%')
  await page.keyboard.press('Shift+Equal')
  await expect(zoom).toHaveText('120%')
  await page.keyboard.press('Shift+Minus')
  await expect(zoom).toHaveText('100%')
  await page.keyboard.press('Shift+Digit1')
  const nodes = page.locator('.react-flow__node')
  await expectFramed(nodes, 4)
  const fit = await zoom.textContent()
  await expect(page.locator('.react-flow__node.selected .group-card')).toBeVisible()
  await page.keyboard.press('Meta+0')
  await expect(zoom).toHaveText('100%')
  await page.keyboard.press('Meta+1')
  await expect(zoom).toHaveText(fit ?? '')
  await expectFramed(nodes, 4)
})

test('an empty selection gives a hint without moving the view', async ({ tangent }) => {
  overview(tangent.boards)
  const before = tangent.read()
  const { page } = await tangent.launch()
  await expect(page.getByLabel('Zoom')).toHaveText('40%')
  await page.keyboard.press('Shift+2')
  await expect(page.getByRole('status')).toHaveText(/select a block or group/i)
  await tangent.quit()
  expect(tangent.read()).toEqual(before)
})

test('typing, shortcut help and open menus keep Shift keys away from the canvas', async ({
  tangent,
}, info) => {
  overview(tangent.boards)
  const { page } = await tangent.launch()
  const zoom = page.getByLabel('Zoom')
  const question = page.locator('[data-id="question"] .block')
  await question.dblclick()
  const editor = page.getByLabel('Block text')
  await expect(editor).toBeFocused()
  for (const key of ['Digit1', 'Digit2', 'Equal', 'Minus']) {
    await page.keyboard.press(`Shift+${key}`)
  }
  await expect(editor).toHaveValue(/!@\+_$/)
  await editor.press('Escape')
  await page.getByLabel('Rename group').click()
  const title = page.getByLabel('Group title')
  await title.press('Shift+Digit2')
  await expect(title).toHaveValue('@')
  await title.press('Escape')
  await expect(zoom).toHaveText('40%')

  await page.getByRole('button', { name: 'Keyboard shortcuts' }).click()
  const sheet = page.getByRole('dialog')
  for (const key of ['⇧1', '⌘1', '⇧2', '⇧+', '⇧-', '⌘0']) await expect(sheet).toContainText(key)
  await page.screenshot({ scale: 'css', path: info.outputPath('shortcuts.png') })
  await page.keyboard.press('Shift+Equal')
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await zoom.click()
  await page.keyboard.press('Shift+Minus')
  await zoom.click()
  await expect(zoom).toHaveText('40%')
  await question.click({ button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Shift+2')
  await expect(page.getByRole('menu')).toBeVisible()
  await expect(zoom).toHaveText('40%')
})

test('select all fits a never-mounted image with its caption at the decoded size', async ({
  tangent,
}) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const board = store.create()
  const image = await store.importFile(board.id, {
    name: 'map.svg',
    mediaType: 'image/svg+xml',
    bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="300"/>'),
  })
  if (!image) throw new Error('Missing map')
  store.save({ ...board, blocks: [{ ...note, text: '', files: [image], x: 4200, y: -800 }] })
  store.flush()
  const { page } = await tangent.launch()
  await expect(page.getByLabel('Zoom')).toBeVisible()
  await expect(page.locator('.block')).toHaveCount(0)
  await page.keyboard.press('Meta+a')
  await page.keyboard.press('Shift+Digit2')
  await expect(page.getByRole('img', { name: 'map.svg' })).toHaveJSProperty('naturalHeight', 300)
  await expectFramed(page.locator('.block[data-selected="true"]'), 1)
})

test('More survives panning and compact zoom, and Fit selection frames the offscreen answer', async ({
  tangent,
}) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  store.save({
    ...store.create(),
    blocks: [{ ...note, author: 'ai', x: 180, y: 100, text: 'Walk one more block.\n'.repeat(24) }],
  })
  store.flush()
  const { page } = await tangent.launch()
  const block = page.locator('.react-flow__node .block')
  const text = block.locator('.text')
  await block.click()
  await page.getByRole('button', { name: 'more', exact: true }).click()
  const height = await text.evaluate((el) => el.scrollHeight)
  await expect(text).toHaveJSProperty('clientHeight', height)

  await page.mouse.move(600, 370)
  await page.mouse.wheel(0, 1000)
  await expect(block).toHaveCount(0)
  // Pan back just far enough to read the end. Returning from compact zoom
  // must use the full answer height even when its label would be offscreen.
  await page.mouse.wheel(0, -600)
  await expect(text).toHaveJSProperty('clientHeight', height)

  for (let step = 0; step < 3; step++) await page.keyboard.press('Shift+Minus')
  await expect(block.locator('.block-label')).toBeVisible()
  await expect.poll(() => tangent.read().view.zoom).toBeLessThan(0.6)
  await page.keyboard.press('Meta+0')
  await expect(text).toHaveJSProperty('clientHeight', height)

  const selected = page.locator('.react-flow__node.selected .block')
  await page.keyboard.press('Shift+2')
  await expectFramed(selected, 1)
  await page.keyboard.press('Meta+0')
  await expect(page.getByLabel('Zoom')).toHaveText('100%')
  await page.mouse.wheel(0, 1000)
  await expect(block).toHaveCount(0)
  await page.keyboard.press('Shift+2')
  await expectFramed(selected, 1)
  await expect(text).toHaveJSProperty('clientHeight', height)
  await expect(block.locator('.more')).toHaveCount(0)
})

test('key-only punctuation fits two notes without taking unmodified keys', async ({ tangent }) => {
  overview(tangent.boards)
  const { page } = await tangent.launch()
  const zoom = page.getByLabel('Zoom')
  await page.locator('[data-id="question"] .block').click()
  await page.locator('[data-id="steps"] .block').click({ modifiers: ['Shift'] })
  const selected = page.locator('.react-flow__node.selected')
  await expect(selected).toHaveCount(2)
  function keyOnly(key: string, shiftKey = true) {
    return page.evaluate(
      (init) => window.dispatchEvent(new KeyboardEvent('keydown', { ...init, cancelable: true })),
      { key, shiftKey },
    )
  }
  expect(await keyOnly('2', false)).toBe(true)
  expect(await keyOnly('+')).toBe(false)
  await expect(zoom).toHaveText('48%')
  expect(await keyOnly('_')).toBe(false)
  await expect(zoom).toHaveText('40%')
  expect(await keyOnly('@')).toBe(false)
  await expectFramed(selected, 2)
  expect(await keyOnly('!')).toBe(false)
  await expectFramed(page.locator('.react-flow__node'), 4)
  await expect(selected).toHaveCount(2)
})

test('Fit board includes a failed run beside a prompt while Fit selection stays on the prompt', async ({
  tangent,
}) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const board = store.create()
  board.blocks.push({ ...note, x: 100, y: 100 })
  board.runs.push({
    id: 'second',
    status: 'failed',
    slot: 1,
    profile: 'test',
    agent: 'claude',
    blockId: note.id,
    cwd: '/example',
    inputs: [],
    outputs: [],
    start: 'fresh',
    startedAt: note.createdAt,
    error: 'The connection closed before the answer arrived.',
  })
  store.save(board)
  store.flush()
  const { page } = await tangent.launch()
  await page.locator('.block').click()
  await page.keyboard.press('Shift+2')
  await expect(page.getByLabel('Zoom')).toHaveText('400%')
  await page.keyboard.press('Shift+1')
  await expectFramed(page.locator('.react-flow__node, .run-card'), 2)
  await expect(page.getByRole('button', { name: 'Run again' })).toBeInViewport()
})

test('fit uses the clipped and expanded heights of a table after overview', async ({ tangent }) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  store.save({
    ...store.create(),
    view: { x: 60, y: 80, zoom: 0.4 },
    blocks: [{ ...note, x: 180, y: 100, title: 'Production', text: weeklyTotals }],
  })
  store.flush()
  const { page } = await tangent.launch()
  const block = page.locator('.react-flow__node .block')
  await expect(block.getByRole('table')).toHaveCount(0)
  await block.getByText('Production').click()
  await page.keyboard.press('Shift+2')
  await expect(block.getByRole('table')).toBeVisible()
  await expectFramed(block, 1)
  const clippedZoom = await page.getByLabel('Zoom').textContent()
  const table = block.getByRole('table')
  const offset = () => table.evaluate((el) => el.parentElement?.scrollLeft)
  await table.getByRole('columnheader').first().hover()
  await page.mouse.wheel(60, 0)
  await expect.poll(offset).toBeGreaterThan(0)
  const left = await offset()
  await block.getByRole('button', { name: 'more', exact: true }).click()
  await page.keyboard.press('Shift+2')
  await expectFramed(block, 1)
  await expect(page.getByLabel('Zoom')).not.toHaveText(clippedZoom ?? '')
  expect(await offset()).toBe(left)

  // A remount gets a new native scroller. Fit must still measure the expanded
  // rows from the board's session state while the live block is offscreen.
  await page.mouse.move(320, 360)
  await page.mouse.wheel(0, 1600)
  await expect(block).toHaveCount(0)
  await page.keyboard.press('Shift+2')
  await expectFramed(block, 1)
  await expect(block.getByRole('button', { name: 'more', exact: true })).toHaveCount(0)
  await expect(table.getByRole('cell', { name: '15', exact: true })).toBeInViewport()
})
