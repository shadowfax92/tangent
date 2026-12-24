/** Branch gestures on a real, isolated canvas, including offscreen document inputs. */
import { expect, type Locator, type Page } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apply, emptyBoard, type Block } from '../../src/board-document'
import { Runner } from '../../src/runner'
import { scripted } from '../../src/runner/scripted'
import { BoardStore } from '../../src/board-store'
import { denseBoard } from '../branch-fixture'
import { note } from '../fixtures'
import { copyPath, importImage, seed, test } from './app'
import { themeMenu } from './theme'
import { answer, next, source, trip } from '../answer-fixture'

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
const fold = (page: Page, id: string) => node(page, id).locator('.branch-button')

async function holdFonts(page: Page) {
  await page.evaluate(() => {
    const ready = new Promise<FontFaceSet>((resolve) =>
      Reflect.set(window, 'releaseFonts', () => resolve(document.fonts)),
    )
    Object.defineProperty(document.fonts, 'ready', { configurable: true, value: ready })
  })
  return () => page.evaluate(() => Reflect.get(window, 'releaseFonts')())
}

function fork() {
  const board = emptyBoard('branches', 'Field notes')
  for (const [id, x, y, text] of [
    ['A', 100, 85, 'Field observations'],
    ['B', 100, 265, 'Check samples'],
    ['C', 100, 470, 'Evidence'],
    ['X', 510, 85, 'Other route'],
    ['M', 510, 470, 'Shared follow-up'],
  ] as const)
    board.blocks.push({ ...note, id, x, y, text })
  board.arrows = ['AB', 'BC', 'CM', 'XM'].map((id) => ({
    id,
    from: id.charAt(0),
    to: id.charAt(1),
  }))
  return board
}

test('folds keep a shared route, nested choices, selections and keyboard focus through reopen', async ({
  tangent,
}) => {
  const board = fork()
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await node(page, 'M').click()
  await fold(page, 'B').click()
  await expect(fold(page, 'B')).toHaveAccessibleName(/Unfold branch.*1 hidden block/)
  await expect(node(page, 'C')).toHaveCount(0)
  await expect(node(page, 'M')).toHaveClass(/selected/)
  await fold(page, 'A').click()
  await expect(fold(page, 'A')).toHaveAccessibleName(/Unfold branch.*2 hidden blocks/)
  await expect(page.locator('.react-flow__edge')).toHaveCount(1)
  await expect(page.locator('.react-flow__minimap-node')).toHaveCount(3)
  await fold(page, 'A').focus()
  await page.keyboard.press('Space')
  await expect(fold(page, 'A')).toBeFocused()
  await expect(fold(page, 'B')).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Enter')
  await expect(fold(page, 'A')).toHaveAttribute('aria-expanded', 'false')
  await node(page, 'X').click()
  await page.keyboard.press('Shift+f')
  await expect(node(page, 'M')).toBeVisible()
  await page.keyboard.press('f')
  await expect(node(page, 'M')).toHaveCount(0)
  await page.keyboard.press('Meta+z')
  await expect(node(page, 'M')).toBeVisible()
  await tangent.quit()
  const saved = tangent.read()
  expect(saved.view).toEqual(board.view)
  expect(saved.blocks).toEqual(
    board.blocks.map((b) => (['A', 'B'].includes(b.id) ? { ...b, folded: true } : b)),
  )
  const reopened = await tangent.launch()
  await expect(fold(reopened.page, 'A')).toHaveAttribute('aria-expanded', 'false')
  await fold(reopened.page, 'A').click()
  await expect(fold(reopened.page, 'B')).toHaveAttribute('aria-expanded', 'false')
})

test('hidden obstacles constrain Tab and Run, and Escape cancels a delayed reservation', async ({
  tangent,
}) => {
  const board = fork()
  const root = board.blocks.find((b) => b.id === 'A')
  const child = board.blocks.find((b) => b.id === 'B')
  if (!root || !child) throw Error('Missing fixture')
  board.arrows = board.arrows.filter((a) => a.id !== 'XM')
  root.folded = true
  child.x = 510
  child.y = 177
  child.text = 'tall\n'.repeat(20)
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await node(page, 'X').click()
  const release = await holdFonts(page)
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.answer-stack')).toHaveCount(1)
  await expect(node(page, 'X')).toHaveClass(/selected/)
  await page.keyboard.press('Escape')
  await expect(page.locator('.answer-stack')).toHaveCount(0)
  await release()
  await node(page, 'X').click()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: 'Block text' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect.poll(() => tangent.read().blocks.at(-1)?.x).toBe(806)
  await page.keyboard.press('Meta+z')
  await node(page, 'X').click()
  await page.keyboard.press('Meta+Enter')
  await expect.poll(() => tangent.read().runs[0]?.status).toBe('done')
  expect(tangent.read().runs).toHaveLength(1)
  expect(tangent.read().runs[0]?.slot).toBe(1)
})

// The chip holds 16px on screen in the overview. Closer in it scales with its
// card, but never below 85%.
for (const [percent, height] of [
  [10, 16],
  [18, 16],
  [88, 14.08],
  [100, 16],
] as const) {
  test(`112 blocks at ${percent}% keep the same viewport and the shared route`, async ({
    tangent,
  }, info) => {
    const board = denseBoard(percent / 100)
    seed(tangent.boards, board)
    const { page } = await tangent.launch()
    const map = page.locator('.react-flow__minimap-node')
    const owner = fold(page, 'L')
    await expect(map).toHaveCount(112)
    await expect(owner).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await page.mouse.move(30, 350)
    await page.screenshot({ scale: 'css', path: info.outputPath(`open-${percent}.png`) })
    const target = await owner.boundingBox()
    if (!target) throw Error('Missing branch control')
    expect(target.height).toBeCloseTo(height, 1)
    await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2)
    await expect(owner).toHaveAccessibleName(/Unfold branch.*54 hidden blocks/)
    await expect(map).toHaveCount(58)
    await expect(owner).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByLabel('Zoom', { exact: true })).toHaveText(`${percent}%`)
    await owner.hover()
    await expect(owner.locator('.branch-count')).toBeVisible()
    expect((await owner.boundingBox())?.height).toBeCloseTo(height, 1)
    await page.screenshot({ scale: 'css', path: info.outputPath(`folded-${percent}.png`) })
    if (percent <= 18) {
      await expect(page.locator('.react-flow__edge')).toHaveCount(57)
      await expect(node(page, 'M')).toBeVisible()
      await fold(page, 'R').click()
      await expect(map).toHaveCount(3)
      await expect(owner).toHaveAccessibleName(/55 hidden blocks/)
      await fold(page, 'R').click()
      await expect(map).toHaveCount(58)
    }
    await owner.click()
    await expect(map).toHaveCount(112)
    if (percent === 18) {
      await fold(page, 'L0').click()
      await expect(map).toHaveCount(107)
      await expect(page.locator('.react-flow__edge')).toHaveCount(106)
      await owner.click()
      await expect(map).toHaveCount(58)
      await owner.click()
      await expect(map).toHaveCount(107)
      await fold(page, 'L0').hover()
      await page.screenshot({ scale: 'css', path: info.outputPath('nested.png') })
      await fold(page, 'L0').click()
    }
    await tangent.quit()
    expect(tangent.read().blocks).toEqual(board.blocks)
    expect(tangent.read().view).toEqual(board.view)
  })
}

test('a partial card keeps its group route and reveals a hidden Path row in one undo', async ({
  tangent,
}, info) => {
  const board = fork()
  for (const block of board.blocks) if (block.id === 'X') block.y = 265
  board.groups = [
    {
      id: 'B',
      title: 'Survey pair',
      blockIds: ['B', 'X'],
      collapsed: true,
      arrows: [{ id: 'group', to: 'M' }],
    },
  ]
  const source = board.blocks.find((b) => b.id === 'C')
  if (!source) throw Error('Missing source')
  source.x = 2000
  seed(tangent.boards, board)
  const { page, app } = await tangent.launch()
  await node(page, 'M').click()
  const original = await copyPath(page, app)
  const card = page.locator('.group-card')
  const anchor = await card.boundingBox()
  await fold(page, 'A').click()
  await expect(card).toContainText('1 folded away')
  expect(await card.boundingBox()).toMatchObject({ x: anchor?.x, y: anchor?.y })
  await expect(page.locator('.react-flow__edge.group-arrow')).toHaveCount(1)
  await expect(page.locator('.react-flow__edge')).toHaveCount(1)
  await expect(page.locator('.path-message').filter({ hasText: 'Hidden in branch' })).toHaveCount(2)
  expect(await copyPath(page, app)).toBe(original)
  await page.screenshot({ scale: 'css', path: info.outputPath('partial-group.png') })
  await page.locator('.path-message').filter({ hasText: 'Check samples' }).click()
  await expect(node(page, 'B')).toHaveClass(/selected/)
  await expect(card).toHaveCount(0)
  await page.keyboard.press('Meta+z')
  await expect(card).toBeVisible()
  await expect(fold(page, 'A')).toHaveAttribute('aria-expanded', 'false')
  await node(page, 'M').click()
  await page.locator('.path-message').filter({ hasText: 'Evidence' }).click()
  await expect(node(page, 'C')).toHaveClass(/selected/)
  await page.keyboard.press('Meta+z')
  await expect(fold(page, 'A')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
  await page.keyboard.press('Backspace')
  await tangent.quit()
  expect(tangent.read().blocks).toHaveLength(5)
  expect(tangent.read().view).toEqual(board.view)
})

test('hiding the focused descendant returns focus to the owner and Tab there stays native', async ({
  tangent,
}) => {
  seed(tangent.boards, fork())
  const { page } = await tangent.launch()
  await node(page, 'A').click()
  await fold(page, 'B').focus()
  await page.keyboard.press('f')
  await expect(fold(page, 'A')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: 'Block text' })).toHaveCount(0)
  await page.keyboard.press('Shift+Tab')
  await expect(fold(page, 'A')).toBeFocused()
  await node(page, 'A').click()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: 'Block text' })).toBeFocused()
  await expect(node(page, 'B')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+z')
  await expect(fold(page, 'A')).toHaveAttribute('aria-expanded', 'false')
  await expect(node(page, 'B')).toHaveCount(0)
})

test('a folded live prompt keeps its own card and a hidden prompt still receives a multipart result', async ({
  tangent,
}, info) => {
  seed(tangent.boards, fork())
  const { page } = await tangent.launch()
  await node(page, 'B').click()
  await page.keyboard.press('f')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-card')).toBeVisible()
  await fold(page, 'A').click()
  await expect(page.locator('.run-card')).toHaveCount(0)
  await expect(fold(page, 'A')).toHaveAccessibleName(/1 running/)
  const { id, runs } = tangent.read()
  const out = join(tangent.boards, id, 'runs', runs[0]?.id ?? '', 'out')
  await expect.poll(() => existsSync(out)).toBe(true)
  writeFileSync(
    join(out, 'answer.json'),
    JSON.stringify({
      blocks: [
        { id: 'summary', text: 'Seasonal comparison' },
        { id: 'detail', parent: 'summary', text: 'More survey plots' },
      ],
    }),
  )
  await node(page, 'A').click()
  await expect(page.getByRole('button', { name: 'Show running' })).toBeVisible()
  await page.screenshot({ scale: 'css', path: info.outputPath('pending.png') })
  await expect(fold(page, 'A')).toHaveAccessibleName(/4 hidden blocks.*2 unread/)
  await expect(node(page, 'A')).toHaveClass(/selected/)
  await expect(page.locator('.block[data-author="ai"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Show unread' }).click()
  await expect(page.locator('.react-flow__node.selected .unread')).toBeVisible()
  await page.keyboard.press('Meta+z')
  await expect(fold(page, 'A')).toHaveAccessibleName(/2 unread/)
  await page.keyboard.press('Meta+z')
  await expect(fold(page, 'A')).toHaveAccessibleName(/2 hidden blocks/)
  await page.keyboard.press('Shift+Meta+z')
  await expect(fold(page, 'A')).toHaveAccessibleName(/2 unread/)
  await tangent.quit()
  const saved = tangent.read()
  expect(saved.runs[0]).toMatchObject({
    status: 'done',
    sessionId: expect.any(String),
    inputs: [
      { blockId: 'A', rev: 1 },
      { blockId: 'B', rev: 1 },
    ],
  })
  expect(saved.blocks.filter((b) => b.unread)).toHaveLength(2)
  expect(saved.view).toEqual(fork().view)
})

test('hidden interrupted turns can be visited, dismissed and retried once', async ({
  tangent,
}, info) => {
  const board = fork()
  const first = board.blocks[0]
  if (!first) throw Error('Missing owner')
  first.folded = true
  seed(
    tangent.boards,
    apply(board, {
      type: 'batch',
      commands: [0, 1].map((slot) => ({
        type: 'startRun',
        id: `stale-${slot}`,
        blockId: 'B',
        slot,
        startedAt: note.createdAt,
        agent: 'claude',
        choice: { login: { kind: 'native' } },
      })),
    }).board,
  )
  const { page } = await tangent.launch()
  await expect(fold(page, 'A')).toHaveAccessibleName(/2 failed/)
  await node(page, 'A').click()
  await page.screenshot({ scale: 'css', path: info.outputPath('failed.png') })
  await page.getByRole('button', { name: 'Show failed' }).click()
  await expect(page.locator('.run-card')).toHaveCount(2)
  await page.getByRole('button', { name: 'Dismiss' }).first().click()
  await fold(page, 'X').click()
  await node(page, 'X').click()
  await page.getByRole('button', { name: 'Run again' }).click()
  await expect
    .poll(() => tangent.read().runs.map((r) => r.status))
    .toEqual(['cancelled', 'cancelled', 'done'])
  expect(tangent.read().runs[2]?.blockId).toBe('B')
})

for (const collapsed of [false, true]) {
  test(`recovery behind a fold respects group ownership, collapsed = ${collapsed}`, async ({
    tangent,
  }, info) => {
    const store = new BoardStore(tangent.boards, (error) => {
      throw error
    })
    const base = store.create()
    store.rename(base.id, 'Recovered field notes')
    const board = fork()
    board.id = base.id
    for (const block of board.blocks) if (block.id === 'X') block.y = 265
    board.groups = [
      {
        id: 'survey',
        title: 'Survey pair',
        blockIds: ['B', 'X'],
        collapsed,
        arrows: [{ id: 'group', to: 'M' }],
      },
    ]
    const runId = 'recovered'
    const started = apply(board, {
      type: 'batch',
      commands: [
        { type: 'setFolded', id: 'A', folded: true },
        {
          type: 'startRun',
          agent: 'claude',
          choice: { login: { kind: 'native' } },
          blockId: 'B',
          slot: 1,
          id: runId,
          startedAt: note.createdAt,
        },
      ],
    }).board
    store.save(started)
    store.flush()
    const snapshot = store.snapshot(base.id)
    const runner = new Runner(
      scripted(() => {
        if (collapsed)
          writeFileSync(
            join(snapshot.directory, 'runs', runId, 'out', 'answer.json'),
            JSON.stringify({
              blocks: [
                { id: 'one', text: 'Summary' },
                { id: 'two', parent: 'one', text: 'Detail' },
              ],
            }),
          )
        return [{ text: 'Single receipt' }]
      }),
      '',
      () => {},
    )
    await runner.start({ ...snapshot, runId })
    const { page } = await tangent.launch()
    const count = collapsed ? 2 : 1
    const owner = fold(page, 'A')
    await expect(owner).toHaveAccessibleName(new RegExp(`${count} unread`))
    await expect(node(page, 'B')).toHaveCount(0)
    await expect(page.locator('.react-flow__edge.group-arrow')).toHaveCount(1)
    await node(page, 'A').click()
    if (collapsed)
      await expect(page.locator('.react-flow__node-card')).toHaveAccessibleName(/2 unread/)
    await page.screenshot({ scale: 'css', path: info.outputPath(`recovered-${collapsed}.png`) })
    await page.getByRole('button', { name: 'Show unread' }).click()
    await expect(page.locator('.react-flow__node.selected .unread')).toBeVisible()
    await page.keyboard.press('Meta+z')
    await expect(owner).toHaveAccessibleName(new RegExp(`${count} unread`))
    await tangent.quit()
    const saved = tangent.read()
    expect(saved.blocks.filter((b) => b.unread)).toHaveLength(count)
    expect(saved.groups[0]?.blockIds).toHaveLength(2 + count)
    expect(saved.groups[0]?.collapsed).toBe(collapsed)
    expect(saved.runs[0]?.inputs).toEqual(started.runs[0]?.inputs)
    expect(saved.runs[0]?.outputs).toHaveLength(count)
    const reopened = await tangent.launch()
    await expect(fold(reopened.page, 'A')).toHaveAccessibleName(new RegExp(`${count} unread`))
    await tangent.quit()
    expect(tangent.read()).toEqual(saved)
  })
}

for (const [percent, height] of [
  [59, 16],
  [60, 13.6],
  [400, 64],
] as const) {
  test(`the branch button at ${percent}% protects editing, ports, drag and double click`, async ({
    tangent,
  }) => {
    const board = fork()
    const zoom = percent / 100
    board.view = { zoom, x: 135 - 100 * zoom, y: 105 - 85 * zoom }
    seed(tangent.boards, board)
    const { page } = await tangent.launch()
    const owner = fold(page, 'A')
    await node(page, 'A').hover()
    await expect(owner).toBeVisible()
    const box = await owner.boundingBox()
    if (!box) throw Error('Missing control')
    expect(box.height).toBeCloseTo(height, 1)
    await page.mouse.move(box.x + 5, box.y + 4)
    await page.mouse.down()
    await page.mouse.move(box.x + 80, box.y + 80)
    await page.mouse.up()
    await expect(owner).toHaveAttribute('aria-expanded', 'true')
    await owner.dblclick()
    await expect(owner).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('textbox')).toHaveCount(0)
    await page.keyboard.press('a')
    await expect(owner).toBeHidden()
    await page.keyboard.press('h')
    await expect(owner).toBeHidden()
    await page.keyboard.press('v')
    await expect(owner).toBeVisible()
    await node(page, 'A').dblclick()
    await expect(page.getByRole('textbox', { name: 'Block text' })).toBeFocused()
    await page.keyboard.type('f')
    await page.keyboard.press('Escape')
    await expect(owner).toHaveAttribute('aria-expanded', 'false')
    await tangent.quit()
    expect(tangent.read().blocks[0]?.text).toBe('Field observationsf')
  })
}

test('a shared child keeps both arrows at +0, a duplicate does nothing and a new link opens the source', async ({
  tangent,
}) => {
  const board = fork()
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await fold(page, 'X').click()
  await expect(fold(page, 'X')).toHaveAccessibleName(/0 hidden blocks/)
  await expect(page.locator('.react-flow__edge')).toHaveCount(4)
  async function link(to: string) {
    await node(page, 'X').hover()
    await node(page, 'X').locator('.react-flow__handle-bottom.arrow-dot').hover()
    await page.mouse.down()
    await node(page, to).hover()
    await page.mouse.up()
  }
  await link('M')
  await expect(page.getByRole('status')).toHaveText(/already exists/)
  await expect(fold(page, 'X')).toHaveAttribute('aria-expanded', 'false')
  await link('B')
  await expect(fold(page, 'X')).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('.react-flow__edge')).toHaveCount(5)
  await page.keyboard.press('Meta+z')
  await expect(fold(page, 'X')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.react-flow__edge')).toHaveCount(4)
})

test('an empty drop on a folded child clears its space and restores the fold on undo', async ({
  tangent,
}) => {
  seed(tangent.boards, fork())
  const { page } = await tangent.launch()
  const owner = fold(page, 'A')
  const child = await node(page, 'B').boundingBox()
  if (!child) throw Error('Missing child')
  await owner.click()
  await node(page, 'A').hover()
  await node(page, 'A').locator('.react-flow__handle-bottom.arrow-dot').hover()
  await page.mouse.down()
  await page.mouse.move(child.x + child.width / 2, child.y + 5, { steps: 10 })
  await page.mouse.up()
  const editor = page.getByRole('textbox', { name: 'Block text' })
  await expect(editor).toBeFocused()
  await expect(node(page, 'B')).toBeVisible()
  const box = await editor.boundingBox()
  if (!box) throw Error('Missing editor')
  expect(
    box.x + box.width <= child.x ||
      box.x >= child.x + child.width ||
      box.y >= child.y + child.height,
  ).toBe(true)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+z')
  await expect(owner).toHaveAttribute('aria-expanded', 'false')
  await tangent.quit()
  expect(tangent.read().blocks).toHaveLength(5)
})

test('More survives a fold and selected layout leaves hidden blocks untouched', async ({
  tangent,
}) => {
  const board = fork()
  const long = board.blocks.find((b) => b.id === 'B')
  if (!long) throw Error('Missing child')
  long.text = 'A long observation\n'.repeat(30)
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await node(page, 'B').getByRole('button', { name: 'more' }).click()
  await fold(page, 'A').click()
  await node(page, 'A').click()
  await node(page, 'X').click({ modifiers: ['Shift'] })
  await page.getByRole('button', { name: 'Auto arrange selection' }).click()
  await expect
    .poll(() => tangent.read().blocks)
    .not.toEqual(board.blocks.map((b) => (b.id === 'A' ? { ...b, folded: true } : b)))
  expect(tangent.read().blocks.find((b) => b.id === 'B')).toEqual(long)
  await page.keyboard.press('Meta+z')
  await expect(fold(page, 'A')).toHaveAttribute('aria-expanded', 'false')
  await fold(page, 'A').click()
  await expect(node(page, 'B').locator('.text')).toHaveAttribute('data-expanded', 'true')
})

test('Stop all and native Undo withdraw uncommitted placement before fonts resolve', async ({
  tangent,
}) => {
  seed(tangent.boards, fork())
  const { page, app } = await tangent.launch()
  await node(page, 'A').click()
  await page.keyboard.press('f')
  const release = await holdFonts(page)
  const pass = page.locator('.answer-stack')
  await page.keyboard.press('Meta+Enter')
  await expect(pass).toHaveCount(1)
  await page.keyboard.press('Meta+.')
  await expect(pass).toHaveCount(0)
  await page.keyboard.press('Tab')
  await expect(pass).toHaveCount(1)
  await app.evaluate(({ Menu }) => {
    const edit = Menu.getApplicationMenu()?.items.find((item) => item.label === 'Edit')
    const item = edit?.submenu?.items.find((item) => item.label === 'Undo')
    if (!item) throw Error('Missing Undo')
    item.click()
  })
  await expect(node(page, 'B')).toBeVisible()
  await expect(pass).toHaveCount(0)
  await release()
  await tangent.quit()
  expect(tangent.read().blocks).toHaveLength(5)
  expect(tangent.read().runs).toHaveLength(0)
})

test('a measured run after an overview edit uses the new formatted anchor on screen and on disk', async ({
  tangent,
}) => {
  const board = fork()
  board.view = { zoom: 0.5, x: 100, y: 100 }
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await node(page, 'X').click()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox')).toBeFocused()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+z')
  await fold(page, 'A').click()
  await node(page, 'X').dblclick()
  await page.getByRole('textbox').fill(Array.from({ length: 10 }, (_, i) => `Line ${i}`).join('\n'))
  await page.keyboard.press('Meta+Enter')
  const pending = page.locator('.run-card')
  await expect(pending).toBeVisible()
  expect(tangent.read().runs[0]?.promptHeight).toBe(226)
  await expect(pending).toHaveCSS('top', '357px')
  await page.keyboard.press('Meta+.')
})

test('a clipped overview image keeps its body and top port separate from the fold control', async ({
  tangent,
}) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const board = store.create()
  const image = await importImage(store, board.id)
  board.blocks = [
    { ...note, id: 'source', text: '', files: [image], width: 96, x: 0, y: 0 },
    { ...note, id: 'child', x: 0, y: 600 },
  ]
  board.arrows = [{ id: 'image-link', from: 'source', to: 'child' }]
  board.view = { x: 100, y: 0, zoom: 0.1 }
  store.save(board)
  store.flush()
  const { page } = await tangent.launch()
  const source = node(page, 'source')
  await expect(source.locator('img')).toHaveJSProperty('naturalWidth', 96)
  const button = fold(page, 'source')
  const port = source.locator('.arrow-dot.react-flow__handle-top')
  await expect
    .poll(() =>
      port.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === el
      }),
    )
    .toBe(true)
  await source.click()
  await expect(source).toHaveClass(/selected/)
  await expect(button).toBeVisible()
  await button.click()
  await expect(node(page, 'child')).toHaveCount(0)
})

test('More during a delayed reply refreshes geometry without withdrawing the request', async ({
  tangent,
}) => {
  const board = fork()
  const source = board.blocks.find((b) => b.id === 'X')
  const owner = board.blocks.find((b) => b.id === 'A')
  if (!source || !owner) throw Error('Missing fixture')
  source.text = 'Observations\n'.repeat(18)
  owner.folded = true
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  const block = node(page, 'X')
  await block.click()
  const release = await holdFonts(page)
  await page.keyboard.press('Tab')
  const pass = page.locator('.answer-stack')
  await expect(pass).toHaveCount(1)
  await block.locator('.more').click()
  await expect(block.locator('.text')).toHaveAttribute('data-expanded', 'true')
  await expect(pass).toHaveCount(1, { timeout: 1000 })
  await release()
  await expect(page.getByRole('textbox', { name: 'Block text' })).toBeFocused()
  await tangent.quit()
  const after = tangent.read()
  expect(after.blocks).toHaveLength(6)
  expect(after.arrows.at(-1)?.from).toBe('X')
  expect(after.blocks.at(-1)?.y).toBeGreaterThan(source.y + 300)
})

test('parallel runs behind a fold can be visited and stopped individually or together', async ({
  tangent,
}) => {
  seed(tangent.boards, fork())
  const { page } = await tangent.launch()
  await node(page, 'B').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Run all agents' }).click()
  const owner = fold(page, 'A')
  await fold(page, 'A').click()
  await expect(owner).toHaveAccessibleName(/3 running/)
  await node(page, 'A').click()
  const running = page.getByRole('button', { name: 'Show running' })
  await running.press('Shift+Tab')
  await expect(page.locator('.branch-tool')).toBeFocused()
  await running.press('Tab')
  await expect(running).not.toBeFocused()
  await expect(owner).toHaveAttribute('aria-expanded', 'false')
  await running.click()
  await expect(node(page, 'B')).toHaveClass(/selected/)
  await page.getByRole('button', { name: 'Stop Codex' }).click()
  await owner.click()
  await expect(owner).toHaveAccessibleName(/2 running/)
  await page.getByRole('button', { name: /Stop all/ }).click()
  await expect(page.locator('.stop-all')).toHaveCount(0)
  await expect(owner).not.toHaveAccessibleName(/running/)
  await tangent.quit()
  const after = tangent.read()
  expect(after.runs.map((r) => r.status)).toEqual(['cancelled', 'cancelled', 'cancelled'])
  expect(after.blocks).toHaveLength(5)
  expect(after.blocks[0]?.folded).toBe(true)
})

test('a folded merge keeps all eight messages and the hidden attachment in Copy and launch', async ({
  tangent,
}, info) => {
  const board = denseBoard(0.18)
  const dir = seed(tangent.boards, board)
  const { app, page } = await tangent.launch()
  const merge = node(page, 'M')
  await merge.click()
  const open = await copyPath(page, app)
  if (!open) throw Error('Missing path')
  expect(open.split('\n')).toHaveLength(8)
  expect(open).toContain('"attachments":["assets/counts.csv"]')
  await fold(page, 'L').click()
  await expect(merge).toHaveClass(/selected/)
  await expect(page.locator('.path-text')).toHaveCount(8)
  await expect(page.getByText(/Hidden in branch/)).toHaveCount(2)
  await expect(page.locator('.path-files')).toHaveText('counts.csv')
  await page.screenshot({ scale: 'css', path: info.outputPath('shared.png') })
  expect(await copyPath(page, app)).toBe(open)
  await merge.click()
  await page.keyboard.press('Meta+Enter')
  await expect.poll(() => tangent.read().runs[0]?.status).toBe('done')
  const run = tangent.read().runs[0]
  expect(run).toMatchObject({ start: 'fresh', startReason: 'merge' })
  expect(run?.inputs.map((i) => i.blockId).sort()).toEqual(
    ['Q', 'L', 'L0', 'L0.0', 'R', 'R0', 'R0.0', 'M'].sort(),
  )
  const captured = await app.evaluate(() => Reflect.get(globalThis, 'tangentFakePrompts'))
  expect(captured).toEqual([
    {
      agent: run?.agent,
      forkFrom: undefined,
      prompt: [
        readFileSync('src/runner/preamble.md', 'utf8').trim(),
        open.replace('assets/counts.csv', join(dir, 'assets/counts.csv')),
        `Reply to message 8. Your output folder is ${JSON.stringify(join(dir, 'runs', run?.id ?? '', 'out'))}.`,
      ].join('\n'),
    },
  ])
  await expect(fold(page, 'L')).toHaveAttribute('aria-expanded', 'false')
})

test('hidden descendants and sent parts have distinct counts, unchanged Copy and a reversible Path visit', async ({
  tangent,
}, info) => {
  const board = trip()
  board.blocks.push({ ...note, id: 'manual', text: 'Pack a lunch', x: 535, y: 620 })
  board.arrows.push(
    { id: 'whole', from: source, to: next.id, parts: true },
    { id: 'open', from: note.id, to: next.id },
    { id: 'extra', from: source, to: 'manual' },
  )
  seed(tangent.boards, board)
  const { page, app } = await tangent.launch()
  await node(page, next.id).click()
  const before = await copyPath(page, app)
  expect(before?.split('\n')).toHaveLength(6)
  const owner = fold(page, source)
  await owner.click()
  await expect(owner).toHaveAccessibleName(/4 hidden blocks/)
  await expect(owner.locator('.branch-count')).toBeVisible()
  await expect(page.getByText('+3 sent')).toBeVisible()
  await expect(page.getByText(/Hidden in branch/)).toHaveCount(3)
  expect(await copyPath(page, app)).toBe(before)
  await page.screenshot({ scale: 'css', path: info.outputPath('sent.png') })
  await page.locator('.path-message').filter({ hasText: 'Summit' }).click()
  await expect(node(page, `${source}.2`)).toHaveClass(/selected/)
  await expect(owner).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Meta+z')
  await expect(owner).toHaveAttribute('aria-expanded', 'false')
  await expect(node(page, `${source}.2`)).toHaveCount(0)
  await tangent.quit()
  expect(tangent.read().arrows).toEqual(board.arrows)
})

test('a visible part cannot reopen a whole-answer destination through a prompt-only route', async ({
  tangent,
}) => {
  const board = trip()
  board.arrows.push(
    { id: 'whole', from: source, to: next.id, parts: true },
    { id: 'independent', from: note.id, to: `${source}.2` },
  )
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await fold(page, source).click()
  await expect(node(page, `${source}.2`)).toBeVisible()
  await expect(node(page, next.id)).toHaveCount(0)
  await expect(fold(page, source)).toHaveAccessibleName(/3 hidden blocks/)
  await expect(fold(page, `${source}.2`)).toHaveCount(0)
  await node(page, source).click()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: 'Block text' })).toBeFocused()
  await expect(node(page, next.id)).toBeVisible()
  await expect.poll(() => tangent.read().arrows.at(-1)).toMatchObject({ from: source, parts: true })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+z')
  await expect(node(page, next.id)).toHaveCount(0)
  await tangent.quit()
  expect(tangent.read().arrows).toEqual(board.arrows)
})

test('Changed above visits a folded offscreen input without reading the answer or losing another fold', async ({
  tangent,
}) => {
  const initial = answer(fork(), 'M', 'merge', [{ text: 'Compare findings', files: [] }])
  const board = apply(initial, {
    type: 'batch',
    commands: [
      { type: 'edit', id: 'C', text: 'Updated evidence' },
      { type: 'move', id: 'C', x: 2400, y: 900 },
      { type: 'move', id: 'answer-merge', x: 510, y: 600 },
      { type: 'setFolded', id: 'A', folded: true },
      { type: 'setFolded', id: 'B', folded: true },
      { type: 'setFolded', id: 'C', folded: true },
    ],
  }).board
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  const changed = page.getByRole('button', { name: 'Changed above · Updated evidence' })
  await changed.click()
  await expect(node(page, 'C')).toHaveClass(/selected/)
  await expect(node(page, 'C')).toBeInViewport()
  await expect(fold(page, 'C')).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Meta+z')
  await expect(changed).toBeVisible()
  await expect(fold(page, 'A')).toHaveAttribute('aria-expanded', 'false')
  await tangent.quit()
  const restored = tangent.read()
  expect(restored.view).toEqual(board.view)
  expect(restored.blocks).toEqual(board.blocks)
})

test('Delete prunes a hidden multi-selection and a partial group card still addresses every member', async ({
  tangent,
}) => {
  const board = fork()
  // The collapsed pair draws at its members' top left. Keep that clear of A.
  for (const block of board.blocks) if (block.id === 'C') block.x = 510
  board.groups = [{ id: 'pair', blockIds: ['C', 'X'], collapsed: true, title: 'Pair' }]
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await node(page, 'B').click()
  await node(page, 'M').click({ modifiers: ['Shift'] })
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(2)
  await fold(page, 'A').click()
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(1)
  await page.keyboard.press('Backspace')
  await expect.poll(() => tangent.read().blocks.map((b) => b.id)).toEqual(['A', 'B', 'C', 'X'])
  await page.keyboard.press('Meta+z')
  const card = page.locator('.group-card')
  await expect(card).toContainText('1 folded away')
  await card.click()
  await page.keyboard.press('Backspace')
  await expect.poll(() => tangent.read().blocks.map((b) => b.id)).toEqual(['A', 'B', 'M'])
  await page.keyboard.press('Meta+z')
  await expect(card).toContainText('1 folded away')
  await page.keyboard.press('Meta+z')
  await tangent.quit()
  const saved = tangent.read()
  expect(saved.blocks).toEqual(board.blocks)
  expect(saved.arrows).toEqual(board.arrows)
  expect(saved.groups).toEqual(board.groups)
})

test('branch controls keep contrast, focus and screen size in all palettes and both System resolutions', async ({
  tangent,
}, info) => {
  const board = apply(fork(), {
    type: 'batch',
    commands: [
      { type: 'setFolded', id: 'A', folded: true },
      {
        type: 'startRun',
        id: 'interrupted',
        blockId: 'B',
        slot: 0,
        startedAt: note.createdAt,
        agent: 'claude',
        choice: { login: { kind: 'native' } },
      },
    ],
  }).board
  seed(tangent.boards, board)
  const { page, app } = await tangent.launch()
  const closed = fold(page, 'A')
  const open = fold(page, 'X')
  await expect(closed).toHaveAccessibleName(/2 hidden blocks.*1 failed/)
  await node(page, 'X').click()
  await page.keyboard.press('p')
  await expect(node(page, 'A')).not.toHaveCSS('opacity', '1')
  await closed.focus()
  const before = await closed.boundingBox()
  const measured: Record<string, number[]> = {}
  for (const [label, palette] of [
    ['Dark', 'dark'],
    ['Nord', 'nord'],
    ['Catppuccin Mocha', 'catppuccin-mocha'],
    ['Flexoki Dark', 'flexoki-dark'],
    ['Light', 'light'],
    ['Catppuccin Latte', 'catppuccin-latte'],
    ['Flexoki Light', 'flexoki-light'],
    ['System', 'light'],
    ['System', 'dark'],
  ] as const) {
    await themeMenu(app, { select: label })
    if (label === 'System') await page.emulateMedia({ colorScheme: palette })
    await expect(page.locator('html')).toHaveAttribute('data-palette', palette)
    await expect(closed).toBeFocused()
    await expect(node(page, 'A')).toHaveCSS('opacity', '1')
    expect(await closed.boundingBox()).toEqual(before)
    await expect(open).toHaveCSS('height', '16px')
    const ratios = await page
      .locator('.react-flow__node .branch-button, .react-flow__node .branch-activity')
      .evaluateAll((elements) => {
        function luminance(color: string) {
          const components = color.match(/[\d.]+/g)?.map(Number)
          if (components?.length !== 3) throw Error('Expected opaque RGB')
          return components.reduce((total, value, i) => {
            const c = value / 255
            const linear = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
            return total + linear * ([0.2126, 0.7152, 0.0722][i] ?? 0)
          }, 0)
        }
        function contrast(one: string, two: string) {
          const a = luminance(one)
          const b = luminance(two)
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
        }
        // The width arc lies on the canvas, right against the card's edge.
        const arc = document.querySelector('.width-corner svg')
        const card = document.querySelector('.react-flow__node .block')
        const canvas = document.querySelector('section[data-overview]')
        if (!arc || !card || !canvas) throw Error('Missing width corner')
        return [
          ...elements.map((el) => {
            const style = getComputedStyle(el)
            return contrast(style.color, style.backgroundColor)
          }),
          ...[card, canvas].map((el) =>
            contrast(getComputedStyle(arc).stroke, getComputedStyle(el).backgroundColor),
          ),
        ]
      })
    expect(ratios).toHaveLength(5)
    expect(Math.min(...ratios), label).toBeGreaterThanOrEqual(4.5)
    measured[`${label} ${palette}`] = ratios.map((value) => Number(value.toFixed(2)))
    if (label === 'Nord' || label === 'Catppuccin Latte')
      await page.screenshot({ scale: 'css', path: info.outputPath(`branch-${palette}.png`) })
  }
  console.log('Branch contrast', measured)
  await tangent.quit()
  expect(tangent.read().blocks).toEqual(board.blocks)
})

function unreadBranch() {
  const board = fork()
  const [owner, child] = board.blocks
  if (!owner || !child) throw Error('Missing branch')
  owner.folded = true
  child.unread = true
  return board
}

test('Tab past Show unread preserves the fold', async ({ tangent }) => {
  const board = unreadBranch()
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await node(page, 'A').click()
  const toolbar = page.locator('.branch-tool')
  const unread = page.getByRole('button', { name: 'Show unread' })
  await toolbar.focus()
  await page.keyboard.press('Tab')
  await expect(unread).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(toolbar).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(unread).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(unread).not.toBeFocused()
  await expect(fold(page, 'A')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('textbox', { name: 'Block text' })).toHaveCount(0)
  await tangent.quit()
  expect(tangent.read().blocks).toEqual(board.blocks)
})

test('Tab and Shift-Tab traverse the activity actions of a collapsed group', async ({
  tangent,
}) => {
  const board = unreadBranch()
  board.groups = [{ id: 'pair', title: 'Samples', blockIds: ['B', 'X'], collapsed: true }]
  const interrupted = apply(board, {
    type: 'startRun',
    id: 'lost',
    blockId: 'B',
    agent: 'claude',
    slot: 0,
    startedAt: note.createdAt,
    choice: { login: { kind: 'native' } },
  }).board
  seed(tangent.boards, interrupted)
  const { page } = await tangent.launch()
  await page.locator('.group-card').click()
  const failed = page.getByRole('button', { name: 'Show failed' })
  const unread = page.getByRole('button', { name: 'Show unread' })
  await failed.focus()
  await page.keyboard.press('Tab')
  await expect(unread).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(failed).toBeFocused()
  await unread.press('Tab')
  await expect(unread).not.toBeFocused()
  await expect(page.locator('.group-card')).toBeVisible()
  await expect(fold(page, 'A')).toHaveAttribute('aria-expanded', 'false')
  await tangent.quit()
  expect(tangent.read().blocks).toEqual(board.blocks)
  expect(tangent.read().groups).toEqual(board.groups)
})

/** Gaining a number and mark must not move an open chip off the pointer, even
 * at its ends, or a second click there would hit the canvas instead. */
async function foldInPlace(page: Page, owner: Locator) {
  const bare = await owner.boundingBox()
  if (!bare) throw Error('Missing branch control')
  for (const x of [bare.x + 1, bare.x + bare.width / 2, bare.x + bare.width - 1]) {
    const at = [x, bare.y + bare.height / 2] as const
    await page.mouse.click(...at)
    await expect(owner).toHaveAttribute('aria-expanded', 'false')
    await page.mouse.click(...at)
    await expect(owner).toHaveAttribute('aria-expanded', 'true')
  }
}

// A card close above takes the two corners there, and one on the right takes
// the next. The image is too short for any corner that would cover its ports.
for (const side of ['beside', 'previous'] as const)
  test(`an overview chip ${side} its card grows left without leaving the pointer`, async ({
    tangent,
  }) => {
    const store = new BoardStore(tangent.boards, (error) => {
      throw error
    })
    const board = store.create()
    const add = (id: string, x: number, y: number, extra: Partial<Block> = {}) =>
      board.blocks.push({ ...note, id, x, y, ...extra })
    add('owner', 0, 0)
    add('right', 280, 0)
    if (side === 'beside') add('above', 0, -60)
    for (let i = 0; i < 12; i++) {
      add(`child-${i}`, 1200, i * 90, { unread: i === 0 })
      board.arrows.push({ id: `link-${i}`, from: 'owner', to: `child-${i}` })
    }
    board.view = { x: 200, y: side === 'beside' ? 200 : 0, zoom: 0.18 }
    store.save(board)
    store.flush()
    const { page } = await tangent.launch()
    const owner = fold(page, 'owner')
    await expect(owner).toHaveAttribute('data-corner', side)
    await foldInPlace(page, owner)
    await owner.click()
    await expect(owner).toHaveAttribute('data-form', 'full')
    await expect(owner).toHaveText('12•')
    const [chip, card] = await Promise.all([owner.boundingBox(), node(page, 'owner').boundingBox()])
    if (!chip || !card) throw Error('Missing branch control')
    expect(chip.x + chip.width).toBeLessThanOrEqual(card.x + 0.5)
  })

// At 18%, the gap to the neighbor fits two 8px squares or only one.
for (const [position, name] of [
  [0, 'overview activity symbol at rest'],
  [376, 'overview activity stays clear of a tight corner and its neighbor'],
  [340, 'overview activity fits beside a neighbor with space only for the sign'],
] as const) {
  test(name, async ({ tangent }, info) => {
    const board = unreadBranch()
    board.view = { x: 200, y: 200, zoom: 0.18 }
    if (position) {
      board.view = { x: 0, y: 0, zoom: 0.18 }
      for (const b of board.blocks)
        if (b.id === 'A' || b.id === 'X') {
          b.x = b.id === 'A' ? 0 : position
          b.y = 0
        }
    }
    seed(tangent.boards, board)
    const { page } = await tangent.launch()
    await page.mouse.move(50, 50)
    const owner = fold(page, 'A')
    await expect(owner).toHaveAttribute('data-kind', 'unread')
    await expect(owner).toHaveAttribute('data-tight', String(!!position))
    await expect(owner).toHaveAccessibleName(/1 unread/)
    const activity = owner.locator('.branch-activity')
    await expect(activity).toBeVisible()
    await expect(activity).toHaveText('•')
    await expect(activity).toHaveCSS('pointer-events', 'none')
    const mark = await activity.boundingBox()
    const sign = await owner.locator('.branch-sign').boundingBox()
    if (!mark || !sign) throw Error('Missing branch control')
    expect(mark.width).toBeGreaterThanOrEqual(8)
    expect(mark.y).toBeGreaterThanOrEqual(0)
    expect(
      mark.x + mark.width <= sign.x + 0.1 ||
        mark.x >= sign.x + sign.width - 0.1 ||
        mark.y + mark.height <= sign.y + 0.1,
    ).toBe(true)
    if (position) {
      const neighbor = await node(page, 'X').boundingBox()
      if (!neighbor) throw Error('Missing neighbor')
      expect(mark.x + mark.width).toBeLessThan(neighbor.x)
    }
    await page.screenshot({
      scale: 'css',
      path: info.outputPath(`overview-activity-${position}.png`),
    })
    await page.mouse.click(sign.x + sign.width / 2, sign.y + sign.height / 2)
    await expect(owner).toHaveAttribute('aria-expanded', 'true')
    await foldInPlace(page, owner)
  })
}
