/** Auto arrange through the real toolbar, renderer measurements and saved board. */
import { expect } from '@playwright/test'
import { BoardStore } from '../../src/board-store'
import { note } from '../fixtures'
import { test } from './app'
import { themeButton, themeOption } from './theme'
import { weeklyTotals } from './markdown'

function fixture(root: string) {
  const store = new BoardStore(root, (error) => {
    throw error
  })
  const board = store.create()
  function save(title?: string) {
    store.save(board)
    store.flush()
    if (title) store.rename(board.id, title)
  }
  return { board, store, save }
}

test('Auto arrange turns a scattered fork and merge into one reversible, saved layout', async ({
  tangent,
}, info) => {
  const { board, save } = fixture(tangent.boards)
  board.blocks = [
    { ...note, id: 'topic', text: 'How can we improve the commute?', x: 432, y: 366 },
    {
      ...note,
      id: 'bus',
      title: 'Bus lanes',
      text: 'Give buses priority during rush hour.',
      x: 770,
      y: 70,
    },
    {
      ...note,
      id: 'bike',
      title: 'Bike network',
      text: 'Connect the gaps in protected lanes.',
      x: 60,
      y: 190,
    },
    {
      ...note,
      id: 'rail',
      title: 'Rail frequency',
      text: 'Add peak trains on the east line.',
      x: 850,
      y: 560,
    },
    { ...note, id: 'pilot', text: 'Which two changes should we pilot?', x: 400, y: 70 },
    { ...note, id: 'review', text: 'Compare travel times after 90 days.', x: 100, y: 600 },
  ]
  for (const branch of ['bus', 'bike', 'rail']) {
    board.arrows.push(
      { id: `to-${branch}`, from: 'topic', to: branch },
      { id: `from-${branch}`, from: branch, to: 'pilot' },
    )
  }
  board.arrows.push({ id: 'review', from: 'pilot', to: 'review' })
  save('A faster commute')
  const { page } = await tangent.launch()
  const button = page
    .getByRole('toolbar', { name: 'Canvas tools' })
    .getByRole('button', { name: /Auto arrange/ })
  const blocks = page.locator('.react-flow__node')
  await expect(blocks).toHaveCount(6)
  await expect(page.locator('.react-flow__edge-path')).toHaveCount(7)
  await page.screenshot({ path: info.outputPath('board-before.png') })
  await button.click()
  await expect.poll(() => tangent.read().blocks).not.toEqual(board.blocks)
  const arranged = tangent.read()
  const [topic, bus, bike, rail, pilot, review] = arranged.blocks
  if (!topic || !bus || !bike || !rail || !pilot || !review) throw new Error('Missing blocks')
  expect(bus.y).toBe(bike.y)
  expect(rail.y).toBe(bike.y)
  expect(bus.y).toBeGreaterThan(topic.y + 140)
  expect(pilot.y).toBeGreaterThan(bus.y + 170)
  expect(review.y).toBeGreaterThan(pilot.y + 140)
  expect(arranged.arrows).toEqual(board.arrows)
  await expect(blocks).toHaveCount(6)
  await page.mouse.move(110, 600)
  await page.screenshot({ path: info.outputPath('board-after.png') })
  await page.keyboard.press('Meta+z')
  await expect.poll(() => tangent.read().blocks).toEqual(board.blocks)
  expect(tangent.read().view).toEqual(board.view)
  await page.keyboard.press('Meta+Shift+z')
  await expect.poll(() => tangent.read()).toEqual(arranged)
  await tangent.quit()
  const reopened = await tangent.launch()
  await expect(reopened.page.locator('.react-flow__node')).toHaveCount(6)
  expect(tangent.read()).toEqual(arranged)
})

test('arranging at overview zoom reserves full Markdown, a hidden portrait image and a failed run', async ({
  tangent,
}) => {
  const { board, store, save } = fixture(tangent.boards)
  const image = await store.importFile(board.id, {
    name: 'poster.svg',
    mediaType: 'image/svg+xml',
    bytes: new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="250"><rect width="100" height="250" fill="blue"/></svg>',
    ),
  })
  if (!image) throw new Error('Missing image')
  board.view.zoom = 0.4
  board.blocks = [
    { ...note, id: 'long', text: 'A line of notes.\n'.repeat(30), x: 6000, y: 5000 },
    { ...note, id: 'image', text: '', width: 340, files: [image], x: 200, y: 120 },
    { ...note, id: 'caption', text: 'Caption', x: 150, y: 20 },
    { ...note, id: 'end', text: 'Next steps', x: 400, y: 80 },
  ]
  board.arrows = [
    { id: 'a', from: 'long', to: 'image' },
    { id: 'b', from: 'image', to: 'caption' },
    { id: 'c', from: 'caption', to: 'end' },
  ]
  board.groups.push({ id: 'g', blockIds: ['image', 'caption'], title: 'Poster', collapsed: true })
  board.runs.push({
    id: 'err',
    status: 'failed',
    slot: 0,
    profile: 'test',
    agent: 'claude',
    blockId: 'caption',
    cwd: '/example',
    inputs: [],
    outputs: [],
    start: 'fresh',
    startedAt: note.createdAt,
    error: 'Long failure message. '.repeat(35),
  })
  save()
  const { page } = await tangent.launch()
  await expect(page.locator('.group-card')).toBeVisible()
  await expect(page.locator('[data-id="long"]')).toHaveCount(0)
  await page.getByRole('button', { name: /Auto arrange/ }).click()
  await expect.poll(() => tangent.read().blocks).not.toEqual(board.blocks)
  const arranged = tangent.read()
  const [long, poster, caption, end] = arranged.blocks
  if (!long || !poster || !caption || !end) throw new Error('Missing blocks')
  expect(poster.y - long.y).toBeGreaterThan(620)
  expect(caption.y - poster.y).toBeGreaterThan(860)
  expect(arranged.groups).toEqual(board.groups)
  expect(arranged.runs).toEqual(board.runs)
  await page.getByRole('button', { name: 'Expand group' }).click()
  const card = page.locator('.run-card')
  await expect(card).toBeVisible()
  expect(end.y - caption.y).toBeGreaterThan(
    (await card.evaluate((element) => element.clientHeight)) + 92,
  )
  await expect(page.getByRole('img', { name: 'poster.svg' })).toBeVisible()
})

test('Shift-selected blocks move together while the rest of the board stays put', async ({
  tangent,
}, info) => {
  const { board, save } = fixture(tangent.boards)
  board.blocks = [
    { ...note, id: 'question', text: 'Where should we test?', x: 420, y: 300 },
    { ...note, id: 'west', text: 'West station', x: 116, y: 140 },
    { ...note, id: 'east', text: 'East station', x: 592, y: 92 },
    { ...note, id: 'keep', text: 'Check the budget first', x: 814, y: 276 },
    { ...note, id: 'keep-too', text: 'Finance meeting on Friday', x: 814, y: 476 },
  ]
  board.arrows = [
    { id: 'west', from: 'question', to: 'west' },
    { id: 'east', from: 'question', to: 'east' },
    { id: 'budget', from: 'keep', to: 'keep-too' },
  ]
  save('Pilot locations')
  const { page } = await tangent.launch()
  const tools = page.getByRole('toolbar')
  await page.getByText('Where should we test?').click()
  await expect(tools.getByRole('button', { name: 'Auto arrange board' })).toBeEnabled()
  await page.getByText('West station').click({ modifiers: ['Shift'] })
  await page.getByText('East station').click({ modifiers: ['Shift'] })
  await page.mouse.move(60, 520)
  await expect(page.getByText('3 selected')).toBeVisible()
  await page.screenshot({ path: info.outputPath('selection-before.png') })
  await tools.getByRole('button', { name: 'Auto arrange selection' }).click()
  await page.mouse.move(60, 520)
  await expect.poll(() => tangent.read().blocks).not.toEqual(board.blocks)
  const arranged = tangent.read()
  expect(arranged.blocks.slice(3)).toEqual(board.blocks.slice(3))
  expect(arranged.view).toEqual(board.view)
  const [question, west, east] = arranged.blocks
  if (!question || !west || !east) throw new Error('Missing selection')
  expect(west.y).toBe(east.y)
  expect(west.y).toBeGreaterThan(question.y + 140)
  await expect(page.getByText('3 selected')).toBeVisible()
  await page.screenshot({ path: info.outputPath('selection-after.png') })
  await page.keyboard.press('Meta+z')
  await expect.poll(() => tangent.read().blocks).toEqual(board.blocks)
})

test('at minimum width a running answer follows its prompt and keeps its reserved space', async ({
  tangent,
}, info) => {
  const { board, save } = fixture(tangent.boards)
  board.blocks = [
    { ...note, text: 'Compare the options', x: 62, y: 190 },
    { ...note, id: 'other', text: 'Next question', x: 330, y: 60 },
  ]
  board.arrows = [{ id: 'link', from: note.id, to: 'other' }]
  save()
  const { page, app } = await tangent.launch()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(840, 520))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(840)
  const tools = page.getByRole('toolbar')
  const button = tools.getByRole('button', { name: 'Auto arrange board' })
  const zoom = page.getByRole('button', { name: 'Zoom', exact: true })
  await expect(button).toBeVisible()
  const toolbar = await tools.boundingBox()
  const utility = await zoom.boundingBox()
  if (!toolbar || !utility) throw new Error('Missing toolbar')
  expect(toolbar.x + toolbar.width).toBeLessThanOrEqual(utility.x)
  await page.getByText('Compare the options').click()
  await page.keyboard.press('Meta+Enter')
  const card = page.locator('.run-card')
  await expect(card).toBeVisible()
  await button.click()
  const prompt = page.locator('.react-flow__node[data-id="question"]')
  const child = page.locator('.react-flow__node[data-id="other"]')
  await expect.poll(async () => (await child.boundingBox())?.y).toBeGreaterThan(240)
  const slot = await card.boundingBox()
  const parent = await prompt.boundingBox()
  const next = await child.boundingBox()
  if (!slot || !parent || !next) throw new Error('Missing run layout')
  // The existing child occupies a column, so Run has already reserved a slot to its right.
  expect(slot.x).toBeGreaterThan(parent.x + parent.width)
  expect(slot.y).toBeGreaterThan(parent.y + parent.height)
  expect(slot.y + slot.height).toBeLessThan(next.y)
  await page.screenshot({ path: info.outputPath('narrow-run.png') })
  const answer = page.locator('.block[data-author="ai"]')
  await expect(answer).toBeVisible()
  expect((await answer.boundingBox())?.y).toBeCloseTo(slot.y)
  expect((await answer.boundingBox())?.x).toBeCloseTo(slot.x)
})

for (const shape of ['a fork and merge', 'an asymmetric merge', 'two obstructed sides']) {
  test(`a direct link around ${shape} remains visible beside the two-step paths`, async ({
    tangent,
  }, info) => {
    const { board, save } = fixture(tangent.boards)
    board.blocks = [
      { ...note, id: 'a', text: 'A · Proposal' },
      { ...note, id: 'b', text: 'B · Pilot' },
      { ...note, id: 'c', text: 'C · Decision' },
      { ...note, id: 'd', text: 'D · Budget' },
    ]
    const asymmetric = shape === 'an asymmetric merge'
    const obstructed = shape === 'two obstructed sides'
    const direct = { id: 'direct', from: obstructed ? 'b' : 'a', to: asymmetric ? 'c' : 'd' }
    const link = (from: string, to: string) => ({ id: `${from}-${to}`, from, to })
    if (obstructed) {
      board.blocks.push({ ...note, id: 'e', text: 'E · Timeline' })
      board.arrows = [link('a', 'c'), link('b', 'c'), direct, link('c', 'd'), link('c', 'e')]
    } else {
      board.arrows = asymmetric
        ? [link('a', 'b'), link('b', 'c'), direct, link('d', 'c')]
        : [link('a', 'b'), link('a', 'c'), link('b', 'd'), link('c', 'd'), direct]
    }
    save('Direct links')
    const { page } = await tangent.launch()
    await page.getByRole('button', { name: /Auto arrange/ }).click()
    await expect.poll(() => tangent.read().blocks).not.toEqual(board.blocks)
    const arranged = tangent.read()
    expect(arranged.arrows).toEqual(board.arrows)
    if (asymmetric) expect(arranged.blocks[0]?.x).not.toBe(arranged.blocks[2]?.x)
    if (asymmetric || obstructed) {
      await page.mouse.move(60, 520)
      await page.screenshot({
        path: info.outputPath(obstructed ? 'row-gaps.png' : 'asymmetric-merge.png'),
      })
    }
    await expect(page.locator('.react-flow__node')).toHaveCount(board.blocks.length)
    const edge = page.locator('.react-flow__edge[data-id="direct"] .react-flow__edge-path')
    // Compare the rendered path with actual screen bounds. An offset curve can
    // clip a corner well away from its midpoint or detour into the other branch.
    const trace = await edge.evaluate((element, { from, to }) => {
      const line = element as SVGPathElement
      const screen = line.getScreenCTM()
      if (!screen) throw new Error('Missing transform')
      const boxes = Array.from(document.querySelectorAll<HTMLElement>('.react-flow__node'))
        .filter(({ dataset }) => dataset.id !== from && dataset.id !== to)
        .map((node) => ({ id: node.dataset.id, box: node.getBoundingClientRect() }))
      const length = line.getTotalLength()
      const point = (at: number) => line.getPointAtLength(at).matrixTransform(screen)
      const ends = { start: point(0).y, end: point(length).y }
      for (let i = 0; i < length; i++) {
        const { x, y } = point(i)
        for (const { id, box } of boxes) {
          if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
            return { ...ends, crossed: id }
        }
      }
      return { ...ends, crossed: null }
    }, direct)
    expect(trace.crossed).toBeNull()
    if (obstructed) {
      const b = await page.locator('.react-flow__node[data-id="b"]').boundingBox()
      const d = await page.locator('.react-flow__node[data-id="d"]').boundingBox()
      if (!b || !d) throw new Error('Missing endpoints')
      expect(Math.abs(trace.start - (b.y + b.height))).toBeLessThan(3)
      expect(Math.abs(trace.end - d.y)).toBeLessThan(3)
    }
  })
}

test('both header actions remain reachable with Path open at minimum width', async ({
  tangent,
}, info) => {
  const { board, save } = fixture(tangent.boards)
  board.blocks = [
    { ...note, x: 12, y: 190 },
    { ...note, id: 'other', text: 'Next question', x: 40, y: 50 },
  ]
  board.arrows = [{ id: 'link', from: note.id, to: 'other' }]
  save()
  const { page, app } = await tangent.launch()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(840, 520))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(840)
  const path = page.getByRole('button', { name: 'Path panel' })
  const theme = themeButton(page)
  const arrange = page.getByRole('button', { name: 'Auto arrange board' })
  await path.click()
  await expect(page.getByRole('region', { name: 'Canvas' })).toHaveCSS('width', '336px')
  const header = page.locator('header')
  expect(await header.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await theme.click()
  await themeOption(page, 'Light').click()
  await expect(theme).toHaveAccessibleName('Theme · Light')
  await arrange.click()
  await expect.poll(() => tangent.read().blocks).not.toEqual(board.blocks)
  await page.mouse.move(60, 320)
  await page.screenshot({ path: info.outputPath('narrow-path.png') })
  await path.click()
  await expect(path).toHaveAttribute('aria-expanded', 'false')
})

test('selecting a collapsed card arranges its hidden members and leaves an unrelated block alone', async ({
  tangent,
}) => {
  const { board, save } = fixture(tangent.boards)
  board.blocks = [
    { ...note, id: 'a', x: 100, y: 170, text: 'Planning notes\n'.repeat(20) },
    { ...note, id: 'b', x: 420, y: 70, text: 'Follow-up' },
    { ...note, id: 'fixed', x: 780, y: 40, text: 'Independent' },
  ]
  board.arrows = [{ id: 'ab', from: 'a', to: 'b' }]
  board.groups.push({ id: 'g', title: 'Plan', blockIds: ['a', 'b'], collapsed: true })
  save()
  const { page } = await tangent.launch()
  await page.locator('.group-card').click()
  await page.getByRole('button', { name: 'Auto arrange selection' }).click()
  await expect.poll(() => tangent.read().blocks).not.toEqual(board.blocks)
  const arranged = tangent.read()
  expect(arranged.blocks[2]).toEqual(board.blocks[2])
  expect(arranged.groups).toEqual(board.groups)
  await page.getByRole('button', { name: 'Expand group' }).click()
  await page.getByRole('button', { name: 'more', exact: true }).click()
  const parent = await page.locator('.react-flow__node[data-id="a"]').boundingBox()
  const child = await page.locator('.react-flow__node[data-id="b"]').boundingBox()
  if (!parent || !child) throw new Error('Missing expanded group')
  expect(parent.height).toBeGreaterThan(400)
  expect(child.y).toBeGreaterThan(parent.y + parent.height + 90)
})

test('Auto arrange leaves room below every row revealed by More', async ({ tangent }) => {
  const { board, save } = fixture(tangent.boards)
  board.blocks = [
    { ...note, text: weeklyTotals, x: 100, y: 60 },
    { ...note, id: 'next', text: 'Next report', x: 420, y: 70 },
  ]
  board.arrows = [{ id: 'a', from: note.id, to: 'next' }]
  save()
  const { page } = await tangent.launch()
  await page.getByRole('button', { name: /Auto arrange/ }).click()
  await expect.poll(() => tangent.read().blocks).not.toEqual(board.blocks)
  const block = page.locator('.block').filter({ has: page.getByRole('table') })
  await block.getByRole('button', { name: 'more', exact: true }).click()
  await expect(block.getByRole('cell', { name: '15', exact: true })).toBeInViewport()
  const first = await block.boundingBox()
  const next = await page.locator('[data-id="next"] .block').boundingBox()
  if (!first || !next) throw new Error('Missing arranged blocks')
  expect(next.y).toBeGreaterThan(first.y + first.height)
})

test('More leaves undo for the group and Auto arrange measures its expanded text while hidden', async ({
  tangent,
}) => {
  const { board, save } = fixture(tangent.boards)
  board.blocks = [
    { ...note, id: 'plan', x: 80, y: 120, text: 'Planning notes\n'.repeat(20) },
    { ...note, id: 'next', x: 420, y: 120, text: 'Follow-up' },
  ]
  board.arrows = [{ id: 'link', from: 'plan', to: 'next' }]
  board.groups = [{ id: 'g', title: 'Plan', blockIds: ['plan', 'next'], collapsed: true }]
  save()
  const { page } = await tangent.launch()
  const expand = page.getByRole('button', { name: 'Expand group' })
  const plan = page.locator('[data-id="plan"] .block')
  await expand.click()
  await plan.locator('.more').click()
  await plan.dblclick()
  await page.getByRole('textbox', { name: 'Block text' }).press('Escape')
  await page.getByText('Follow-up').click()
  await expect(plan.locator('.text')).toHaveAttribute('data-expanded', 'true')
  await page.keyboard.press('Meta+z')
  await expect(plan).toHaveCount(0)

  await page.locator('.group-card').click()
  await page.getByRole('button', { name: 'Auto arrange selection' }).click()
  await expect.poll(() => tangent.read().blocks).not.toEqual(board.blocks)
  await expand.click()
  await expect(plan.locator('.text')).toHaveAttribute('data-expanded', 'true')
  const parent = await plan.boundingBox()
  const child = await page.locator('[data-id="next"] .block').boundingBox()
  if (!parent || !child) throw new Error('Missing expanded group')
  // One 46px block and two 46px gaps, with no spare line for a More button.
  expect(child.y - parent.y - parent.height).toBe(138)
})
