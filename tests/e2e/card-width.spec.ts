/** Width gestures on a real, isolated canvas. The table and answers are synthetic. */
import { expect, type Locator, type Page } from '@playwright/test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { emptyBoard, type Block } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'
import { answer, source, trip } from '../answer-fixture'
import { note } from '../fixtures'
import { copyPath, drag, importImage, seed, test } from './app'

const base = 264
const max = 856

const table = [
  '| Route | Ferry | Distance | Climb | Cafe | Notes |',
  '| --- | --- | ---: | ---: | --- | --- |',
  '| North loop | 08:15 | 24 km | 310 m | Harbour | Sheltered until noon |',
  '| Ridge path | 09:40 | 31 km | 720 m | None | Carry water |',
  '| Bay trail | 10:05 | 18 km | 90 m | Two | Good for beginners |',
].join('\n')

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
const chip = (page: Page, id: string) => node(page, id).locator('.branch-button')
const corner = (page: Page, id: string, at: 'top' | 'bottom' = 'top') =>
  node(page, id).locator(`.width-corner[data-corner="${at}"]`)

async function boxOf(target: Locator) {
  const box = await target.boundingBox()
  if (!box) throw Error('Missing target')
  return box
}
async function middle(target: Locator) {
  const { x, y, width, height } = await boxOf(target)
  return { x: x + width / 2, y: y + height / 2 }
}
async function resize(page: Page, id: string, dx: number, at?: 'top' | 'bottom') {
  const { x, y } = await middle(corner(page, id, at))
  await drag(page, x, y, dx, 20)
}
/** Leave the button down so a test can interrupt the drag. */
async function grab(page: Page, id: string, dx: number) {
  const at = await middle(corner(page, id))
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + dx, at.y, { steps: 5 })
  return { x: at.x + dx, y: at.y }
}
/** Layout pixels, so a zoomed canvas reports board units. */
const widthOf = (page: Page, id: string) =>
  node(page, id)
    .locator('.block')
    .evaluate((el) => (el as HTMLElement).offsetWidth)
const heightOf = (page: Page, id: string) =>
  node(page, id)
    .locator('.block')
    .evaluate((el) => (el as HTMLElement).offsetHeight)

const raw = (root: string) =>
  readFileSync(join(root, readdirSync(root)[0] ?? '', 'board.json'), 'utf8')

/** `routes` has a table and a child. `near` starts one column gap away. */
function island() {
  const board = emptyBoard('island', 'Island routes')
  const add = (id: string, x: number, y: number, text: string, extra: Partial<Block> = {}) =>
    board.blocks.push({ ...note, id, x, y, text, ...extra })
  add('routes', 40, 40, `# Heron Bay is the best fit\n${table}`, { author: 'ai' })
  add('near', 336, 40, 'Where could we stay?')
  add('child', 40, 480, 'What should we pack?')
  add('kid', 336, 480, 'Call the harbour')
  board.arrows = [
    { id: 'down', from: 'routes', to: 'child' },
    { id: 'side', from: 'near', to: 'kid' },
  ]
  board.view = { x: 0, y: 40, zoom: 1 }
  return board
}

for (const zoom of [0.6, 1, 2])
  for (const at of ['top', 'bottom'] as const)
    test(`the ${at} corner sets the width at ${zoom * 100}% as one undo step`, async ({
      tangent,
    }) => {
      const board = island()
      board.view = { x: zoom === 2 ? -60 : 0, y: 20, zoom }
      seed(tangent.boards, board)
      const before = raw(tangent.boards)
      const { page } = await tangent.launch()
      const scroller = node(page, 'routes').locator('.table-scroll')
      const overflow = () => scroller.evaluate((el) => el.scrollWidth - el.clientWidth)
      await expect.poll(overflow).toBeGreaterThan(0)
      const tall = await heightOf(page, 'routes')

      await resize(page, 'routes', 300 * zoom, at)
      expect(await widthOf(page, 'routes')).toBe(564)
      expect(await overflow()).toBe(0)
      expect(await heightOf(page, 'routes')).toBeLessThan(tall)
      await expect(node(page, 'routes')).toHaveClass(/selected/)
      await expect
        .poll(() => tangent.read().blocks)
        .toEqual(board.blocks.map((b) => (b.id === 'routes' ? { ...b, width: 564 } : b)))
      const wide = raw(tangent.boards)

      await page.keyboard.press('Meta+z')
      await expect.poll(() => raw(tangent.boards) === before).toBe(true)
      expect(await widthOf(page, 'routes')).toBe(base)
      await page.keyboard.press('Shift+Meta+z')
      await expect.poll(() => raw(tangent.boards) === wide).toBe(true)
      await tangent.quit()
      const reopened = await tangent.launch()
      await expect.poll(() => widthOf(reopened.page, 'routes')).toBe(564)
    })

test('the limits hold, and dragging back to the start removes the saved width', async ({
  tangent,
}) => {
  const board = island()
  const near = board.blocks.find((b) => b.id === 'near')
  if (!near) throw Error('Missing fixture')
  // Older boards can hold the base explicitly. Pressing must not tidy it away.
  near.width = base
  seed(tangent.boards, board)
  const before = raw(tangent.boards)
  const { page } = await tangent.launch()
  await expect(corner(page, 'routes')).toHaveCSS('cursor', 'e-resize')
  for (const id of ['routes', 'near'])
    for (const at of ['top', 'bottom'] as const) {
      const { x, y } = await middle(corner(page, id, at))
      await page.mouse.click(x, y)
      await page.mouse.dblclick(x, y)
    }
  await expect(page.getByRole('textbox')).toHaveCount(0)
  await resize(page, 'routes', 1100)
  expect(await widthOf(page, 'routes')).toBe(max)
  await expect(corner(page, 'routes')).toHaveCSS('cursor', 'w-resize')
  await expect.poll(() => tangent.read().blocks[0]?.width).toBe(max)
  await resize(page, 'routes', -900)
  expect(await widthOf(page, 'routes')).toBe(base)
  await expect.poll(() => raw(tangent.boards) === before).toBe(true)
  await tangent.quit()
  expect(raw(tangent.boards)).toBe(before)
})

test('Escape, lost capture and an offscreen card all cancel without touching redo', async ({
  tangent,
}) => {
  const board = island()
  seed(tangent.boards, board)
  const before = raw(tangent.boards)
  const { page } = await tangent.launch()
  await resize(page, 'routes', 100)
  await page.keyboard.press('Meta+z')
  await expect.poll(() => raw(tangent.boards) === before).toBe(true)

  await grab(page, 'routes', 200)
  expect(await widthOf(page, 'routes')).toBe(464)
  await page.keyboard.press('Escape')
  expect(await widthOf(page, 'routes')).toBe(base)
  await expect(node(page, 'routes')).toHaveClass(/selected/)
  await page.mouse.move(900, 500)
  await page.mouse.up()
  expect(await widthOf(page, 'routes')).toBe(base)

  const held = await grab(page, 'routes', 200)
  await corner(page, 'routes').evaluate((el) => el.releasePointerCapture(1))
  await page.mouse.move(held.x + 40, held.y)
  await expect.poll(() => widthOf(page, 'routes')).toBe(base)
  await page.mouse.up()
  expect(raw(tangent.boards)).toBe(before)
  await page.keyboard.press('Shift+Meta+z')
  await expect.poll(() => widthOf(page, 'routes')).toBe(364)
  await page.keyboard.press('Meta+z')

  await grab(page, 'routes', 200)
  await page.mouse.wheel(0, 6000)
  await expect(node(page, 'routes')).toHaveCount(0)
  await page.mouse.up()
  await tangent.quit()
  expect(tangent.read().blocks).toEqual(board.blocks)
})

test('a drag cut short by a pan or an overview zoom leaves the old size on the canvas', async ({
  tangent,
}) => {
  const board = island()
  const [routes] = board.blocks
  if (!routes) throw Error('Missing fixture')
  routes.width = max
  routes.author = 'user'
  board.blocks = board.blocks.filter((b) => ['routes', 'child'].includes(b.id))
  board.arrows = []
  board.groups = [{ id: 'trip', title: 'Trip', blockIds: ['routes'], collapsed: false }]
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  const size = () =>
    page
      .locator('.group-outline')
      .evaluate((el) => [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight])
  const rest = await size()
  await grab(page, 'routes', -500)
  await expect.poll(size).not.toEqual(rest)
  await page.mouse.wheel(0, 6000)
  await expect(node(page, 'routes')).toHaveCount(0)
  await expect.poll(size).toEqual(rest)
  await page.mouse.up()
  await page.keyboard.press('Meta+z')
  await expect(node(page, 'routes')).toBeVisible()

  // An overview label is short, so only a waiting run shows the full height.
  await node(page, 'routes').click()
  await page.keyboard.press('Meta+Enter')
  const run = page.locator('.run-card')
  await expect(run).toBeVisible()
  const top = await run.evaluate((el) => (el as HTMLElement).offsetTop)
  await grab(page, 'routes', -500)
  await expect.poll(() => run.evaluate((el) => (el as HTMLElement).offsetTop)).not.toBe(top)
  await expect(async () => {
    await page.keyboard.press('Shift+Minus')
    await expect(corner(page, 'routes')).toHaveCount(0, { timeout: 200 })
  }).toPass()
  await expect.poll(() => run.evaluate((el) => (el as HTMLElement).offsetTop)).toBe(top)
  await page.mouse.up()
  await page.keyboard.press('Meta+.')
  await tangent.quit()
  expect(tangent.read().blocks[0]?.width).toBe(max)
})

test('resizing keeps this card’s open editor and closes any other', async ({ tangent }) => {
  seed(tangent.boards, island())
  const { page } = await tangent.launch()
  const editor = page.getByRole('textbox', { name: 'Block text' })
  await node(page, 'near').dblclick()
  await expect(editor).toBeFocused()
  await page.keyboard.type(' Two nights')
  await grab(page, 'near', 120)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  expect(await widthOf(page, 'near')).toBe(base)
  await expect(editor).toBeFocused()
  await resize(page, 'near', 120)
  await expect(editor).toBeFocused()
  await page.keyboard.type(' please')
  expect(await widthOf(page, 'near')).toBe(384)
  await resize(page, 'routes', 60)
  await expect(editor).toHaveCount(0)
  await expect(node(page, 'routes')).toHaveClass(/selected/)
  await expect
    .poll(() => tangent.read().blocks[1])
    .toMatchObject({ width: 384, text: 'Where could we stay? Two nights please' })
})

test('the edge stays under a resting pointer while the canvas pans', async ({ tangent }) => {
  seed(tangent.boards, island())
  const { page } = await tangent.launch()
  const { x } = await grab(page, 'routes', 200)
  const gap = async () => {
    const box = await boxOf(node(page, 'routes'))
    return box.x + box.width - x
  }
  const before = await gap()
  const left = (await boxOf(node(page, 'routes'))).x
  await page.mouse.wheel(90, 0)
  await expect.poll(async () => (await boxOf(node(page, 'routes'))).x).toBeCloseTo(left - 90, 0)
  expect(Math.abs((await gap()) - before)).toBeLessThanOrEqual(1)
  expect(await widthOf(page, 'routes')).toBe(554)
  await page.mouse.up()
  await expect.poll(() => tangent.read().blocks[0]?.width).toBe(554)
})

test('the slider takes Tab, every key and one undo step per held key', async ({ tangent }) => {
  const board = island()
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  const slider = page.getByRole('slider', { name: /^Card width · .*Heron Bay/ })
  // With one card selected, Tab on the canvas would create a reply.
  await node(page, 'routes').click()
  await chip(page, 'routes').focus()
  await page.keyboard.press('Tab')
  await expect(slider).toBeFocused()
  await expect(slider).toHaveAttribute('aria-valuemin', String(base))
  await expect(slider).toHaveAttribute('aria-valuemax', String(max))
  for (const [key, width] of [
    ['ArrowRight', 280],
    ['ArrowLeft', 264],
    ['ArrowLeft', 264],
    ['ArrowUp', 280],
    ['ArrowDown', 264],
    ['End', max],
    ['Home', base],
    ['Space', base],
  ] as const) {
    await page.keyboard.press(key)
    await expect(slider, key).toHaveAttribute('aria-valuenow', String(width))
  }
  for (const presses of [5, 3]) {
    for (let i = 0; i < presses; i++) await page.keyboard.down('ArrowRight')
    await page.keyboard.up('ArrowRight')
  }
  await expect(slider).toHaveAttribute('aria-valuenow', '392')
  await page.keyboard.press('Meta+z')
  await expect(slider).toHaveAttribute('aria-valuenow', '344')
  await page.keyboard.press('Meta+z')
  await expect(slider).toHaveAttribute('aria-valuenow', '264')
  await expect(slider).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(slider).not.toBeFocused()
  await expect(page.getByRole('textbox')).toHaveCount(0)
  await tangent.quit()
  expect(tangent.read().blocks).toEqual(board.blocks)
})

/** Which of a card's controls the browser would not hit at their own center. */
async function missed(page: Page, id: string) {
  await node(page, id).hover()
  return node(page, id).evaluate((card) => {
    const all = card.querySelectorAll('.width-corner, .branch-button, .arrow-dot')
    return [...all].flatMap((el) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      const hit = document.elementFromPoint(x + width / 2, y + height / 2)
      return el.contains(hit) ? [] : [`${el.className} got ${hit?.className}`]
    })
  })
}

for (const zoom of [0.6, 1, 2])
  test(`corners, chip and ports stay separate on tight cards at ${zoom * 100}%`, async ({
    tangent,
  }) => {
    const store = new BoardStore(tangent.boards, (error) => {
      throw error
    })
    const board = store.create()
    const image = await importImage(store, board.id)
    const add = (id: string, x: number, y: number, extra: Partial<Block> = {}) =>
      board.blocks.push({ ...note, id, x, y, text: 'One line', ...extra })
    add('line', 0, 0)
    add('beside', base + 32, 0)
    add('grouped', 0, 130)
    add('image', base + 32, 130, { text: '', files: [image], width: 96 })
    add('far', 0, 4000)
    board.arrows = ['line', 'beside', 'grouped'].map((id) => ({
      id: `${id}-far`,
      from: id,
      to: 'far',
    }))
    // The longest chip on the narrowest card reaches past its top port.
    for (let i = 0; i < 12; i++) {
      add(`photo-${i}`, 400, 4000 + i * 80, { unread: i === 0 })
      board.arrows.push({ id: `photo-${i}`, from: 'image', to: `photo-${i}` })
    }
    for (const b of board.blocks) if (b.id === 'image') b.folded = true
    board.groups = [{ id: 'trip', title: 'Trip', blockIds: ['grouped'], collapsed: false }]
    board.view = { x: 40, y: 60, zoom }
    store.save(board)
    store.flush()
    const { page } = await tangent.launch()
    await expect(node(page, 'image').locator('img')).toHaveJSProperty('naturalWidth', 96)
    for (const id of ['line', 'beside', 'grouped']) {
      await expect(node(page, id).locator('.width-corner')).toHaveCount(2)
      expect(await missed(page, id), id).toEqual([])
    }
    // Images keep their own corner handle.
    await expect(node(page, 'image').locator('.width-corner')).toHaveCount(0)
    await expect(chip(page, 'image')).toHaveText('12•')
    expect(await missed(page, 'image'), 'image').toEqual([])
    const target = await chip(page, 'line').evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      const hits = [-11.5, 11.5].map((dy) =>
        el.contains(document.elementFromPoint(x + width / 2, y + height / 2 + dy)),
      )
      return { hits, top: y }
    })
    expect(target.hits).toEqual([true, true])
  })

// A narrow image slides its chip left to clear its own port, toward the corner
// of the card one gap away. The number gives way to the mark when both don't
// fit, which for two digits is up to 72%.
for (const [zoom, unread, numbered] of [
  [0.6, true, false],
  [0.6, false, true],
  [0.72, true, false],
  [1, true, true],
  [2, true, true],
] as const)
  for (const at of ['top', 'bottom'] as const)
    test(`a folded image never takes its neighbor’s ${at} corner at ${zoom * 100}%${unread ? '' : ' without a mark'}`, async ({
      tangent,
    }) => {
      const store = new BoardStore(tangent.boards, (error) => {
        throw error
      })
      const board = store.create()
      const image = await importImage(store, board.id)
      const add = (id: string, x: number, y: number, extra: Partial<Block> = {}) =>
        board.blocks.push({ ...note, id, x, y, text: 'One line', ...extra })
      add('left', 0, 0)
      // Line the image's top edge, and so its chip, up with either corner.
      const y = at === 'top' ? 0 : 46
      add('image', base + 32, y, { text: '', files: [image], width: 96, folded: true })
      for (let i = 0; i < 12; i++) {
        add(`photo-${i}`, 400, 4000 + i * 80, { unread: unread && i === 0 })
        board.arrows.push({ id: `photo-${i}`, from: 'image', to: `photo-${i}` })
      }
      board.view = { x: 40, y: 60, zoom }
      store.save(board)
      store.flush()
      const before = raw(tangent.boards)
      const { page } = await tangent.launch()
      await expect(node(page, 'image').locator('img')).toHaveJSProperty('naturalWidth', 96)
      expect(await heightOf(page, 'left')).toBe(46)
      const branch = chip(page, 'image')
      const target = corner(page, 'left', at)

      // The whole target is free, not just its center.
      const stolen = await target.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect()
        let count = 0
        for (let i = 0.5; i < 20; i++)
          for (let j = 0.5; j < 20; j++) {
            const hit = document.elementFromPoint(x + (width * i) / 20, y + (height * j) / 20)
            if (hit?.closest('.branch-button')) count++
          }
        return count
      })
      expect(stolen).toBe(0)
      const { x: cx, y: cy } = await middle(target)
      const { x, width } = await boxOf(target)
      for (const px of [cx, x + width - 1]) {
        await page.mouse.click(px, cy)
        await expect(node(page, 'left')).toHaveClass(/selected/)
        await expect(branch).toHaveAttribute('aria-expanded', 'false')
      }
      expect(await widthOf(page, 'left')).toBe(base)
      expect(raw(tangent.boards)).toBe(before)

      // The selected card's Run bar would cover the image.
      await page.keyboard.press('Escape')
      // The chip keeps its port, its mark and the spoken count at every size.
      expect(await missed(page, 'image')).toEqual([])
      await expect(branch).toHaveAccessibleName(
        unread ? /12 hidden blocks.*1 unread/ : /12 hidden blocks/,
      )
      const count = await branch
        .locator('.branch-count')
        .evaluate((el) => ({ width: (el as HTMLElement).offsetWidth, needs: el.scrollWidth }))
      expect(count.width).toBe(numbered ? count.needs : 0)
      const activity = branch.locator('.branch-activity')
      await expect(activity).toHaveCount(unread ? 1 : 0)
      if (unread) {
        await expect(activity).toHaveCSS('font-size', '9px')
        const [shell, mark] = [await boxOf(branch), await boxOf(activity)]
        expect(mark.width).toBeGreaterThanOrEqual(9)
        expect(mark.x).toBeGreaterThanOrEqual(shell.x)
        expect(mark.x + mark.width).toBeLessThanOrEqual(shell.x + shell.width)
      }

      // Both controls still do their own job from there.
      await resize(page, 'left', 24 * zoom, at)
      await expect.poll(() => tangent.read().blocks[0]?.width).toBe(base + 24)
      await expect(branch).toHaveAttribute('aria-expanded', 'false')
      await page.keyboard.press('Meta+z')
      await expect.poll(() => raw(tangent.boards) === before).toBe(true)
      await page.keyboard.press('Escape')
      const own = await middle(branch)
      await page.mouse.click(own.x, own.y)
      await expect(branch).toHaveAttribute('aria-expanded', 'true')
      expect(await widthOf(page, 'left')).toBe(base)
      await page.keyboard.press('Meta+z')
      await expect(branch).toHaveAttribute('aria-expanded', 'false')
      await tangent.quit()
      expect(tangent.read().blocks).toEqual(board.blocks)
    })

test('a drag between a corner and a chip fires only the control it started on', async ({
  tangent,
}) => {
  const board = island()
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await node(page, 'near').hover()
  const start = await middle(corner(page, 'routes'))
  const other = await middle(chip(page, 'near'))
  await drag(page, start.x, start.y, other.x - start.x, other.y - start.y)
  expect(await widthOf(page, 'routes')).toBeGreaterThan(base)
  await expect(chip(page, 'near')).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Meta+z')
  await expect.poll(() => widthOf(page, 'routes')).toBe(base)
  await node(page, 'routes').hover()
  const own = await middle(chip(page, 'routes'))
  await drag(page, own.x, own.y, start.x - own.x, start.y - own.y)
  await expect(chip(page, 'routes')).toHaveAttribute('aria-expanded', 'true')
  await tangent.quit()
  expect(tangent.read().blocks).toEqual(board.blocks)
})

test('a waiting reply survives its own card’s resize and clears the new height', async ({
  tangent,
}) => {
  const board = island()
  const [routes, near] = board.blocks
  if (!routes || !near) throw Error('Missing fixture')
  routes.width = 600
  near.x = 900
  // A reply waits only when a card that isn't drawn has to be measured first.
  near.folded = true
  board.arrows = board.arrows.filter((a) => a.id === 'side')
  board.blocks = board.blocks.filter((b) => b.id !== 'child')
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  // That measurement needs fonts, so hold them back until after the resize.
  await page.evaluate(() => {
    const ready = new Promise<FontFaceSet>((resolve) =>
      Reflect.set(window, 'releaseFonts', () => resolve(document.fonts)),
    )
    Object.defineProperty(document.fonts, 'ready', { configurable: true, value: ready })
  })
  const pending = page.locator('.answer-stack')
  await node(page, 'routes').click()
  await page.keyboard.press('Tab')
  await expect(pending).toHaveCount(1)
  await resize(page, 'near', 60)
  await expect(pending).toHaveCount(0)

  await node(page, 'routes').click()
  await page.keyboard.press('Tab')
  await expect(pending).toHaveCount(1)
  const short = await heightOf(page, 'routes')
  await resize(page, 'routes', -400)
  const tall = await heightOf(page, 'routes')
  expect(tall).toBeGreaterThan(short)
  await expect(pending).toHaveCount(1)
  await page.evaluate(() => Reflect.get(window, 'releaseFonts')())
  await expect(page.getByRole('textbox', { name: 'Block text' })).toBeFocused()
  await page.keyboard.type('And the ferry?')
  await page.keyboard.press('Escape')
  await tangent.quit()
  const saved = tangent.read().blocks
  expect(saved).toHaveLength(4)
  expect(saved[3]?.y).toBeGreaterThanOrEqual(40 + tall)
})

test('an arrow dropped from a wide card centers the new card on the pointer', async ({
  tangent,
}) => {
  const board = island()
  board.blocks = [{ ...note, id: 'wide', x: 100, y: 60, text: 'Wide', width: 700 }]
  board.arrows = []
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await node(page, 'wide').hover()
  const port = await middle(node(page, 'wide').locator('.arrow-dot.react-flow__handle-bottom'))
  await drag(page, port.x, port.y, 0, 200)
  await expect(page.getByRole('textbox', { name: 'Block text' })).toBeFocused()
  await page.keyboard.type('New')
  await page.keyboard.press('Escape')
  await expect(page.locator('.react-flow__node')).toHaveCount(2)
  const dropped = await middle(page.locator('.react-flow__node').last())
  expect(Math.abs(dropped.x - port.x)).toBeLessThanOrEqual(1)
})

test('a group outline, collapse, expand and Fit follow the width', async ({ tangent }) => {
  const board = island()
  board.groups = [{ id: 'trip', title: 'Trip', blockIds: ['routes', 'child'], collapsed: false }]
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  const outline = page.locator('.group-outline')
  const narrow = (await boxOf(outline)).width
  const { x } = await grab(page, 'routes', 500)
  // The outline moves with the live edge, before anything is saved.
  await expect.poll(async () => (await boxOf(outline)).width).toBeCloseTo(narrow + 500, 0)
  expect(tangent.read().blocks[0]?.width).toBeUndefined()
  expect(x).toBeLessThan(1440)
  await page.mouse.up()
  await outline.getByRole('button', { name: 'Collapse' }).click()
  await expect(page.locator('.group-card')).toBeVisible()
  await page.getByRole('button', { name: 'Expand group' }).click()
  await expect.poll(() => widthOf(page, 'routes')).toBe(764)
  await expect.poll(async () => (await boxOf(outline)).width).toBeCloseTo(narrow + 500, 0)
  await page.keyboard.press('Escape')
  await page.mouse.wheel(700, 0)
  await page.keyboard.press('Shift+Digit1')
  const canvas = await boxOf(page.getByRole('region', { name: 'Canvas' }))
  await expect
    .poll(async () => {
      const card = await boxOf(node(page, 'routes'))
      return card.x >= canvas.x && card.x + card.width <= canvas.x + canvas.width
    })
    .toBe(true)
})

test('undo is exact after the resized card has left the canvas', async ({ tangent }) => {
  const board = island()
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  const arrow = page.locator('.react-flow__edge[data-id="down"] .react-flow__edge-path')
  const height = await heightOf(page, 'routes')
  const path = await arrow.getAttribute('d')
  await resize(page, 'routes', 300)
  await expect.poll(() => tangent.read().blocks[0]?.width).toBe(564)
  await page.mouse.wheel(0, 6000)
  await expect(node(page, 'routes')).toHaveCount(0)
  // Pans are undo steps, so the first undo brings the card back.
  await page.keyboard.press('Meta+z')
  await expect(node(page, 'routes')).toBeVisible()
  await page.keyboard.press('Meta+z')
  await expect.poll(() => widthOf(page, 'routes')).toBe(base)
  expect(await heightOf(page, 'routes')).toBe(height)
  await expect(arrow).toHaveAttribute('d', path ?? '')
})

test('a resize changes nothing an agent is sent and marks no answer as changed', async ({
  tangent,
}) => {
  const linked = trip()
  linked.arrows.push({ id: 'into', from: source, to: 'next' })
  const board = answer(linked, 'next', 'later', [{ text: 'Start at the ridge', files: [] }])
  for (const b of board.blocks) if (b.id === 'answer-later') Object.assign(b, { x: 530, y: 480 })
  seed(tangent.boards, board)
  const { page, app } = await tangent.launch()
  const stale = page.getByRole('button', { name: /^Changed above/ })
  await node(page, 'next').click()
  const before = await copyPath(page, app)
  await resize(page, 'next', 100)
  await resize(page, source, 40)
  await expect
    .poll(() => tangent.read().blocks.filter((b) => b.width === 364 || b.width === 304).length)
    .toBe(2)
  await node(page, 'next').click()
  expect(await copyPath(page, app)).toBe(before)
  await expect(stale).toHaveCount(0)
  await tangent.quit()
  const revisions = (blocks: Block[]) => blocks.map(({ id, rev }) => [id, rev])
  expect(revisions(tangent.read().blocks)).toEqual(revisions(board.blocks))
})

test('an image that gained a caption keeps its saved width within the text limits', async ({
  tangent,
}) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const board = store.create()
  const files = [await importImage(store, board.id)]
  board.blocks = [120, 480, 1200].map((width, i) => ({
    ...note,
    id: `photo-${width}`,
    text: 'The harbour at low tide',
    files,
    width,
    x: 20,
    y: 20 + i * 220,
  }))
  store.save(board)
  store.flush()
  const before = raw(tangent.boards)
  const { page } = await tangent.launch()
  await expect.poll(() => widthOf(page, 'photo-120')).toBe(base)
  expect(await widthOf(page, 'photo-480')).toBe(480)
  expect(await widthOf(page, 'photo-1200')).toBe(max)
  expect(raw(tangent.boards)).toBe(before)
  await resize(page, 'photo-480', -400)
  await expect.poll(() => tangent.read().blocks.map((b) => b.width)).toEqual([120, undefined, 1200])
})
