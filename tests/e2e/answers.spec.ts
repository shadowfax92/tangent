/** Drive the real receipt and preview paths with local output files. No adapter
 * knows about these fixtures or needs a special test-only prompt. */
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { apply } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'
import { Runner } from '../../src/runner'
import { scripted } from '../../src/runner/scripted'
import { note } from '../fixtures'
import { test } from './app'
import { stations } from './markdown'

const diagram = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 240 120">
 <rect width="240" height="120" rx="5" fill="#252830"/>
 <g fill="#78c2d4"><rect x="28" y="28" width="64" height="64" rx="3"/>
 <rect x="148" y="28" width="64" height="64" rx="32"/></g></svg>`
const tree = JSON.stringify({
  blocks: [
    {
      id: 'summary',
      title: 'Two shapes',
      text: 'Both span the same width.',
      files: ['shapes.svg', 'notes.md'],
    },
    { id: 'a', parent: 'summary', text: '# Square\nFour straight sides and four corners.' },
    {
      id: 'b',
      parent: 'summary',
      title: 'Circle',
      text: 'Every point on the rim is equally far from the center.',
      files: ['demo.html'],
    },
  ],
})

async function seed(boards: string, manifest: string, collapsed = false) {
  const store = new BoardStore(boards, (error) => {
    throw error
  })
  const runId = 'shapes'
  const { board } = apply(
    {
      ...store.create(),
      blocks: [
        { ...note, text: 'Compare a square and a circle.', x: 180, y: 45 },
        { ...note, id: 'topic', text: 'Geometry', x: 520, y: 45 },
      ],
    },
    {
      type: 'startRun',
      agent: 'claude',
      choice: { login: { kind: 'native' } },
      slot: 0,
      startedAt: note.createdAt,
      id: runId,
      blockId: note.id,
    },
  )
  store.save(
    collapsed
      ? apply(board, { type: 'group', id: 'g', blockIds: [note.id, 'topic'] }).board
      : board,
  )
  const snapshot = store.snapshot(board.id)
  const runner = new Runner(
    scripted(() => {
      const out = join(snapshot.directory, 'runs', runId, 'out')
      writeFileSync(join(out, 'answer.json'), manifest)
      writeFileSync(join(out, 'shapes.svg'), diagram)
      writeFileSync(join(out, 'notes.md'), '# Shapes\n\nCompare their areas.')
      writeFileSync(join(out, 'demo.html'), '<h1>Circle area</h1>')
      return [{ text: '# Original reply\nTwo shapes.' }]
    }),
    '',
    () => {},
  )
  await runner.start({ ...snapshot, runId })
}

const answers = '.react-flow__node .block[data-author="ai"]'

test('a recovered tree fans out with previews and a single undo', async ({ tangent }, info) => {
  await seed(tangent.boards, tree)
  const { page } = await tangent.launch()
  const blocks = page.locator(answers)
  await expect(blocks).toHaveCount(3)
  await expect(blocks.locator('.unread')).toHaveCount(3)
  await expect(blocks.getByRole('img', { name: 'shapes.svg' })).toHaveJSProperty(
    'naturalWidth',
    240,
  )
  const edges = page.locator('.react-flow__edge-path[marker-end]')
  await expect(edges).toHaveCount(3)
  const boxes = await blocks.evaluateAll((elements) =>
    elements.map((element) => {
      const { x, y, width, bottom } = element.getBoundingClientRect()
      return { x, y, width, bottom }
    }),
  )
  const [head, first, last] = boxes
  if (!head || !first || !last) throw new Error('Missing stack')
  expect(head.width).toBe(264)
  for (const child of [first, last]) {
    expect(child.width).toBe(head.width)
    expect(child.y - head.bottom).toBeGreaterThanOrEqual(46)
  }
  expect(first.y).toBe(last.y)
  expect(first.x + first.width + 32).toBeLessThanOrEqual(last.x)
  expect(head.x).toBe((first.x + last.x) / 2)
  await page.screenshot({ path: info.outputPath('linked-answer.png') })
  await page.keyboard.press('Meta+z')
  await expect(blocks).toHaveCount(0)
  await page.keyboard.press('Shift+Meta+z')
  await expect(edges).toHaveCount(3)
  for (const file of ['shapes.svg', 'notes.md', 'demo.html']) {
    await page.getByRole('button', { name: `Preview ${file}` }).click()
    const preview = page.getByRole('dialog')
    if (file.endsWith('.svg'))
      await expect(preview.locator('img')).toHaveJSProperty('naturalWidth', 240)
    if (file.endsWith('.md')) await expect(preview.locator('h1')).toHaveText('Shapes')
    if (file.endsWith('.html'))
      await expect(preview.frameLocator('iframe').locator('h1')).toHaveText('Circle area')
    await preview.getByRole('button', { name: 'Close preview' }).click()
  }
  await tangent.quit()
  const board = tangent.read()
  expect(board.runs[0]?.outputs).toHaveLength(3)
  expect(board.view).toEqual({ x: 0, y: 0, zoom: 1 })
  for (const file of board.blocks.flatMap((block) => block.files)) {
    expect(existsSync(join(tangent.boards, board.id, file.path))).toBe(true)
  }
})

test('a hidden branch shows an unread card and opens as individual answers', async ({
  tangent,
}) => {
  await seed(tangent.boards, tree, true)
  const { page } = await tangent.launch()
  await expect(page.locator('.group-card').getByLabel('Unread')).toBeVisible()
  await expect(page.locator('.group-status')).toContainText('5 blocks')
  await expect(page.locator(answers)).toHaveCount(0)
  await page.getByRole('button', { name: 'Expand group' }).click()
  await expect(page.locator(answers)).toHaveCount(3)
  await expect(page.locator('.react-flow__edge-path[marker-end]')).toHaveCount(3)
  await tangent.quit()
  const saved = tangent.read()
  expect(saved.groups[0]?.blockIds).toEqual([
    note.id,
    'topic',
    ...saved.blocks.slice(2).map((b) => b.id),
  ])
})

test('replying to a branch continues the run and each part can reveal a later edit', async ({
  tangent,
}, info) => {
  const { page } = await tangent.launch()
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await page.mouse.dblclick(350, 90)
  const input = page.getByRole('textbox', { name: 'Block text' })
  await input.fill('Compare two routes.')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-card')).toBeVisible()
  // Land the manifest in this process so the scripted save is still available.
  const { id, runs } = tangent.read()
  const parent = runs[0]
  if (!parent) throw new Error('Missing launch')
  const out = join(tangent.boards, id, 'runs', parent.id, 'out')
  await expect.poll(() => existsSync(out)).toBe(true)
  writeFileSync(
    join(out, 'answer.json'),
    JSON.stringify({
      blocks: [
        { id: 'summary', text: 'Two routes' },
        { id: 'a', parent: 'summary', text: '# Ridge\nA steep climb.' },
        { id: 'b', parent: 'summary', text: '# Valley\nLonger and more sheltered.' },
      ],
    }),
  )
  const blocks = page.locator(answers)
  await expect(blocks).toHaveCount(3)
  await expect(blocks.locator('.run-start')).toHaveText('From canvas text · 1 block')
  const ridge = blocks.filter({ hasText: 'Ridge' })
  await ridge.click()
  await page.keyboard.press('Tab')
  await expect(input).toBeFocused()
  await input.fill('How steep?')
  await page.keyboard.press('Escape')
  await expect(page.locator('.run-origin')).toContainText('May continue')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-card')).toContainText('Continues its conversation')
  await expect(blocks.last()).toContainText('Continues its conversation')
  const before = await ridge.boundingBox()
  await page.getByText('Compare two routes.', { exact: true }).dblclick()
  await input.fill('Compare three routes.')
  await page.keyboard.press('Escape')
  const change = { name: 'Changed above · Compare three routes.' }
  await expect(blocks.getByRole('button', change)).toHaveCount(4)
  expect(await ridge.boundingBox()).toEqual(before)
  await page.screenshot({ path: info.outputPath('continued-tree.png') })
  await ridge.getByRole('button', change).click()
  await expect(page.locator('.block[data-selected="true"]')).toHaveText('Compare three routes.')
  await tangent.quit()
  const [treeRun, child, extra] = tangent.read().runs
  if (!treeRun || !child || extra) throw new Error('Expected exactly two runs')
  expect(child).toMatchObject({
    start: 'continued',
    parentRunId: parent.id,
    inputs: [...parent.inputs, ...treeRun.outputs.slice(0, 2), { blockId: child.blockId, rev: 1 }],
  })
})

test('a live malformed answer shows a note outside the original text and keeps the attachment', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await page.mouse.dblclick(460, 180)
  await page.getByRole('textbox', { name: 'Block text' }).fill('Describe the two shapes.')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-card')).toBeVisible()
  const { id, runs } = tangent.read()
  const run = runs[0]
  if (!run) throw new Error('Missing launch')
  const out = join(tangent.boards, id, 'runs', run.id, 'out')
  await expect.poll(() => existsSync(out)).toBe(true)
  writeFileSync(join(out, 'answer.json'), '{')
  writeFileSync(join(out, 'shapes.svg'), diagram)
  const answer = page.locator(answers)
  await expect(answer.getByRole('note')).toContainText('not valid JSON')
  await expect(answer.getByRole('img', { name: 'shapes.svg' })).toHaveJSProperty(
    'naturalWidth',
    240,
  )
  await tangent.quit()
  expect(tangent.read().blocks.at(-1)).toMatchObject({
    title: 'A new branch',
    text: 'This is a scripted Claude reply.',
    files: [{ name: 'shapes.svg' }],
  })
})

test('multiple roots share a row and leave clearance for More above a descendant', async ({
  tangent,
}) => {
  const blocks = [
    { id: 'first', text: 'A long paragraph. '.repeat(28) },
    { id: 'child', parent: 'first', text: 'Details' },
    { id: 'second', text: 'Independent root' },
  ]
  await seed(tangent.boards, JSON.stringify({ blocks }))
  const { page } = await tangent.launch()
  await expect(page.locator(answers)).toHaveCount(3)
  await expect(page.getByRole('button', { name: 'more', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'more', exact: true }).click()
  const head = await page.locator(answers).first().boundingBox()
  const child = await page.locator(answers).nth(1).boundingBox()
  const second = await page.locator(answers).last().boundingBox()
  expect(second?.y).toBe(head?.y)
  expect(second?.x).toBeGreaterThan((head?.x ?? 0) + (head?.width ?? 0))
  if (!head || !child) throw new Error('Missing answer bounds')
  expect(child.y).toBeGreaterThan(head.y + head.height)
  await tangent.quit()
  expect(tangent.read().blocks[2]?.text).toBe(blocks[0]?.text)
})

test('a scripted answer preserves table semantics and column alignment', async ({ tangent }) => {
  await seed(tangent.boards, JSON.stringify({ blocks: [{ id: 'report', text: stations }] }))
  const { page } = await tangent.launch()
  const table = page.locator(answers).getByRole('table')
  await expect(table.getByRole('columnheader')).toHaveText([
    'Station',
    'Shift',
    'Units',
    'Efficiency',
    'Notes',
  ])
  await expect(table.getByRole('row')).toHaveCount(4)
  await expect(table.locator('strong')).toHaveText('Orchid')
  await expect(table.getByRole('cell', { name: 'Elm | Ash' })).toBeVisible()
  await expect(table.locator('code')).toHaveText('Pine')
  const alignments = ['left', 'center', 'right', 'right']
  for (const row of [table.getByRole('row').first(), table.getByRole('row').nth(1)]) {
    for (const [index, alignment] of alignments.entries()) {
      await expect(row.locator('th, td').nth(index)).toHaveCSS('text-align', alignment)
    }
  }
})

test('wide answer tables scroll independently of More, canvas pan and zoom', async ({
  tangent,
}) => {
  const text = `Shift | Count\n--- | ---:\nAM | 3\n\n${stations}`
  await seed(tangent.boards, JSON.stringify({ blocks: [{ id: 'report', text }] }))
  const { page } = await tangent.launch()
  const answer = page.locator(answers)
  const tables = answer.getByRole('table')
  await expect(tables).toHaveCount(2)
  const small = tables.first()
  const wide = tables.last()
  const offset = () => wide.evaluate((table) => table.parentElement?.scrollLeft)
  const box = await answer.boundingBox()
  expect(box?.width).toBe(264)
  const viewport = page.locator('.react-flow__viewport')
  const view = () => viewport.evaluate((el) => getComputedStyle(el).transform)
  const initial = await view()
  await wide.getByRole('columnheader').first().hover()
  await page.mouse.wheel(85, 0)
  await expect.poll(offset).toBeGreaterThan(0)
  expect(await answer.boundingBox()).toEqual(box)
  expect(await view()).toBe(initial)

  const left = await offset()
  await answer.getByRole('button', { name: 'more', exact: true }).click()
  await expect(answer.locator('.text')).toHaveAttribute('data-expanded', 'true')
  expect(await offset()).toBe(left)
  const token = wide.getByRole('cell', { name: /abcdefghijkl/ })
  expect(await token.evaluate((cell) => cell.scrollWidth <= cell.clientWidth)).toBe(true)
  expect(await answer.locator('.text').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  )
  await wide.getByRole('columnheader').nth(1).hover()
  await page.mouse.wheel(0, 25)
  await expect.poll(view).not.toBe(initial)
  const panned = await view()
  await small.getByRole('columnheader').first().hover()
  await page.mouse.wheel(30, 0)
  await expect.poll(view).not.toBe(panned)
  expect(await small.evaluate((table) => table.parentElement?.scrollLeft)).toBe(0)
  await wide.getByRole('columnheader').nth(1).hover()
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -35)
  await page.keyboard.up('Control')
  await expect(page.getByLabel('Zoom')).not.toHaveText('100%')
})

test('a deep answer keeps tables at full width and separates the sibling branch', async ({
  tangent,
}) => {
  const blocks = [
    { id: 'a', text: 'Production' },
    { id: 'b', parent: 'a', text: 'Factories' },
    { id: 'c', parent: 'b', text: 'Factory one' },
    { id: 'd', parent: 'c', text: 'Shifts' },
    { id: 'e', parent: 'd', text: stations },
    { id: 'f', parent: 'a', text: 'Summary' },
  ]
  await seed(tangent.boards, JSON.stringify({ blocks }))
  const { page } = await tangent.launch()
  // The root's model line can push the final part past the virtualized viewport.
  await page.setViewportSize({ width: 1440, height: 1040 })
  const parts = page.locator(answers)
  const child = parts.nth(4)
  await expect(child.getByRole('table')).toBeVisible()
  await expect(child.getByRole('button', { name: 'more', exact: true })).toBeVisible()
  await expect(child).toHaveCSS('width', '264px')
  expect(await child.locator('.text').evaluate((el) => el.scrollWidth === el.clientWidth)).toBe(
    true,
  )
  const childBox = await child.boundingBox()
  const next = await parts.nth(5).boundingBox()
  if (!childBox || !next) throw new Error('Missing measured answers')
  const sibling = await parts.nth(1).boundingBox()
  if (!sibling) throw new Error('Missing first branch')
  expect(next.x).toBeGreaterThan(sibling.x + sibling.width)
  expect(next.y).toBe(sibling.y)
  expect(next.y).toBeLessThan(childBox.y)
})
