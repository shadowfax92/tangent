/** Drive actual gestures and compare preview, disk and main's fake transport
 * against the same independent 20-member transcript. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Locator, type Page } from '@playwright/test'
import { note } from '../fixtures'
import { apply } from '../../src/board-document'
import { expectedIds, groupBoard, transcript } from '../group-fixture'
import { copyPath, drag, seed, test } from './app'

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
const card = (page: Page) => page.locator('.group-card').first()
const edge = (page: Page) => page.locator('.react-flow__edge.group-arrow')

const json = transcript()
  .map((line) => JSON.stringify(line))
  .join('\n')

async function connect(page: Page, source: Locator, target: Locator, body = false) {
  await source.hover()
  if (!body) await source.locator('.arrow-dot.react-flow__handle-bottom').hover()
  await page.mouse.down()
  const box = await target.boundingBox()
  if (!box) throw Error('Missing arrow target')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 })
  await expect(page.getByText('Release to connect')).toBeVisible()
  await page.mouse.up()
}

test('card drag, Path and a fresh merge send exactly the same context after reopen', async ({
  tangent,
}, info) => {
  const dir = seed(tangent.boards, groupBoard(false))
  const { app, page } = await tangent.launch()
  const target = node(page, 'T')
  await connect(page, card(page), target)
  await expect(edge(page)).toHaveCount(1)
  await expect(card(page).locator('.arrow-dot.tail')).toHaveCount(1)
  await target.click()
  await expect(edge(page)).toHaveClass(/on-path/)
  await expect(card(page).locator('.tail.lit')).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('collapsed-lit.png') })
  expect(await copyPath(page, app)).toBe(json)
  await expect(page.locator('.path-text')).toHaveText(transcript().map((m) => m.message))
  await page.screenshot({ path: info.outputPath('path.png') })
  for (const [index, instructions] of ['', 'Use three bullets.'].entries()) {
    if (instructions) {
      await page.getByRole('textbox', { name: 'Board instructions' }).fill(instructions)
    }
    await target.click()
    await expect(
      page
        .getByRole('complementary', { name: 'What the agent gets' })
        .getByText(/starts from canvas text · merge/i)
        .first(),
    ).toBeVisible()
    await page.keyboard.press('Meta+Enter')
    await expect.poll(() => tangent.read().runs[index]?.status).toBe('done')
    const run = tangent.read().runs[index]
    expect(run).toMatchObject({
      start: 'fresh',
      startReason: 'merge',
      inputs: expectedIds.map((blockId, i) => ({ blockId, rev: i + 1 })),
    })
    expect(run?.instructionsRev).toBe(index || undefined)
    const captured = await app.evaluate(() => Reflect.get(globalThis, 'tangentFakePrompts'))
    const output = join(dir, 'runs', run?.id ?? '', 'out')
    expect(captured[index]).toEqual({
      agent: run?.agent,
      forkFrom: undefined,
      prompt: [
        readFileSync('src/runner/preamble.md', 'utf8').trim(),
        ...transcript(`${dir}/`).map((message) => JSON.stringify(message)),
        ...(instructions
          ? [`Board instructions for this turn (JSON string) ${JSON.stringify(instructions)}`]
          : []),
        `Reply to message 22. Your output folder is ${JSON.stringify(output)}.`,
      ].join('\n'),
    })
  }
  await tangent.quit()
  expect(tangent.read().groups[0]?.arrows).toEqual([{ id: expect.any(String), to: 'T' }])
  const reopened = await tangent.launch()
  await expect(edge(reopened.page)).toHaveCount(1)
  await node(reopened.page, 'T').click()
  expect(await copyPath(reopened.page, reopened.app)).toBe(json)
})

// Keep both frame edges, the new child and the regroup candidates on screen.
function compactBoard(connected = true) {
  const board = groupBoard(connected)
  const coords: Record<string, [number, number]> = {
    root: [28, 100],
    m01: [352, 96],
    m02: [352, 495],
    lone: [705, 92],
    T: [352, 304],
    down: [756, 470],
  }
  board.blocks = board.blocks.flatMap((b) => {
    const xy = coords[b.id]
    return xy ? [{ ...b, x: xy[0], y: xy[1] }] : []
  })
  board.arrows = board.arrows.filter((a) => coords[a.from] && coords[a.to])
  board.groups = board.groups.map((g) => ({ ...g, blockIds: ['m01', 'm02'] }))
  return board
}

async function expand(page: Page) {
  await page.getByRole('button', { name: 'Expand group' }).first().click()
  await expect(page.locator('.group-outline')).toBeVisible()
}
async function pressUndo(page: Page) {
  await page.keyboard.press('Meta+z')
}
async function pressRedo(page: Page) {
  await page.keyboard.press('Meta+Shift+z')
}
async function clickStroke(line: Locator, page: Page) {
  const point = await line.evaluate((path: SVGPathElement) => {
    const at = path.getPointAtLength(path.getTotalLength() / 2)
    const { x, y } = at.matrixTransform(path.getScreenCTM() ?? undefined)
    return { x, y }
  })
  await page.mouse.click(point.x, point.y)
}

test('the dashed edge owns one delete, reveals an independent direct link and clears card deletion', async ({
  tangent,
}, info) => {
  const board = compactBoard()
  board.arrows.push(
    { id: 'member', from: 'm01', to: 'T' },
    { id: 'other', from: 'm02', to: 'down' },
  )
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  const direct = page.locator('.react-flow__edge[data-id="member"]')
  await expect(direct).toHaveCount(0)
  await expect(edge(page).locator('path').first()).not.toHaveCSS('stroke-dasharray', 'none')
  await expect(page.locator('.react-flow__edge[data-id="other"] path').first()).toHaveCSS(
    'stroke-dasharray',
    'none',
  )
  await clickStroke(edge(page).locator('.react-flow__edge-path'), page)
  await expect(edge(page)).toHaveClass(/selected/)
  await expect(card(page).locator('.tail.lit')).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('selected.png') })
  await page.keyboard.press('Backspace')
  await expect(edge(page)).toHaveCount(0)
  await expect(direct).toHaveCount(1)
  await pressUndo(page)
  await expand(page)
  await expect(direct).toHaveCount(1)
  await expect(edge(page)).toHaveCount(1)
  await expect(page.locator('.react-flow__node-frame .tail')).toHaveCount(1)
  await page.getByRole('button', { name: 'Collapse', exact: true }).click()
  await card(page).click()
  await page.keyboard.press('Backspace')
  await expect(card(page)).toHaveCount(0)
  await expect(edge(page)).toHaveCount(0)
  await pressUndo(page)
  await expect(edge(page)).toHaveCount(1)
  await page.keyboard.press('Meta+a')
  await page.keyboard.press('Backspace')
  await expect(page.locator('.react-flow__node')).toHaveCount(0)
  await pressUndo(page)
  await expect(edge(page)).toHaveCount(1)
  await expect(direct).toHaveCount(0)
})

test('card and block refusals never push a history entry', async ({ tangent }) => {
  seed(tangent.boards, compactBoard(false))
  const { page } = await tangent.launch()
  const target = node(page, 'T')
  await expect(card(page)).toBeVisible()
  await page.getByRole('button', { name: 'Arrow', exact: true }).click()
  for (const [source, dest, message] of [
    [card(page), target, /already exists/],
    [card(page), node(page, 'root'), /loop/],
    [target, card(page), /Expand the group/],
    [card(page), card(page), null],
  ] as const) {
    await connect(page, card(page), target, true)
    await expect(edge(page)).toHaveCount(1)
    await page.getByRole('button', { name: 'Arrow', exact: true }).click()
    if (!message) {
      const rect = await source.boundingBox()
      if (!rect) throw Error('Missing source')
      await drag(page, rect.x + 32, rect.y + 35, 54, 0)
      await expect(page.locator('section [role=status]')).toHaveCount(0)
    } else {
      await connect(page, source, dest, true)
      if (message) await expect(page.locator('section [role=status]')).toHaveText(message)
    }
    await expect(edge(page)).toHaveCount(1)
    await pressUndo(page)
    await expect(edge(page)).toHaveCount(0)
    await page.getByRole('button', { name: 'Arrow', exact: true }).click()
  }
  await connect(page, card(page), target, true)
  await page.keyboard.press('v')
  await expand(page)
  await connect(page, target, node(page, 'm02'))
  await expect(page.locator('section [role=status]')).toHaveText(/loop/)
  await pressUndo(page)
  await expect(card(page)).toBeVisible()
  await pressUndo(page)
  await expect(edge(page)).toHaveCount(0)
  await connect(page, target, node(page, 'lone'))
  const ordinary = page.locator('.react-flow__edge[aria-label="Edge from T to lone"]')
  await clickStroke(ordinary.locator('.react-flow__edge-path'), page)
  await page.keyboard.press('Backspace')
  await expect(ordinary).toHaveCount(0)
})

test('expansion, an arriving answer and ungroup preserve the inspectable path', async ({
  tangent,
}, info) => {
  const board = groupBoard()
  // Leave room for the summary beside the large expanded footprint.
  board.blocks = board.blocks.map((b) => (b.id === 'T' ? { ...b, x: 54, y: 300 } : b))
  seed(tangent.boards, board)
  const { app, page } = await tangent.launch()
  await node(page, 'T').click()
  await page.keyboard.press('Meta+Enter')
  await expect.poll(() => tangent.read().runs[0]?.status).toBe('done')
  await expand(page)
  await expect(edge(page)).toHaveAttribute('aria-label', /from frame:G to T/)
  await expect(page.locator('.react-flow__node-frame .tail')).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('expanded.png') })
  await node(page, 'm01').click()
  await page.keyboard.press('Meta+Enter')
  await expect.poll(() => tangent.read().groups[0]?.blockIds.length).toBe(21)
  const summary = tangent.read().runs[0]
  expect(summary?.inputs).toHaveLength(22)
  await expect(node(page, `answer-${summary?.id}`).locator('.changed-above')).toBeVisible()
  await node(page, 'T').click()
  const after = await copyPath(page, app)
  expect(after?.split('\n')).toHaveLength(23)
  await page.keyboard.press('p')
  await page.getByRole('button', { name: 'Ungroup' }).click()
  await expect(edge(page)).toHaveCount(0)
  await expect.poll(() => tangent.read().arrows.filter((a) => a.to === 'T').length).toBe(5)
  await node(page, 'T').click()
  expect(await copyPath(page, app)).toBe(after)
  await pressUndo(page)
  await expect(edge(page)).toHaveCount(1)
  expect(await copyPath(page, app)).toBe(after)
  await pressRedo(page)
  await expect(edge(page)).toHaveCount(0)
  expect(await copyPath(page, app)).toBe(after)
})

test('collapsing while a member runs adds its answer to the group path', async ({
  tangent,
}, info) => {
  seed(tangent.boards, groupBoard())
  const { page, app } = await tangent.launch()
  await expand(page)
  await node(page, 'm01').click()
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-card')).toBeVisible()
  await page.getByRole('button', { name: 'Collapse', exact: true }).click()
  await expect(card(page)).toContainText('21 blocks')
  await node(page, 'T').click()
  expect((await copyPath(page, app))?.split('\n')).toHaveLength(23)
  await page.screenshot({ path: info.outputPath('collapsed-answer.png') })
})

test('partial regroup gives notice and full regroup transfers the title, context and changed mark', async ({
  tangent,
}) => {
  const board = compactBoard()
  board.blocks = board.blocks.map((b) =>
    b.id === 'T' ? { ...b, y: 490 } : b.id === 'm02' ? { ...b, y: 275 } : b,
  )
  seed(tangent.boards, board)
  const { page, app } = await tangent.launch()
  const target = node(page, 'T')
  await target.click()
  await page.keyboard.press('Meta+Enter')
  await expect.poll(() => tangent.read().runs[0]?.status).toBe('done')
  await target.click()
  const before = await copyPath(page, app)
  await page.keyboard.press('p')
  await expand(page)
  for (const full of [false, true]) {
    await node(page, 'm02').click()
    if (full) await node(page, 'm01').click({ modifiers: ['Shift'] })
    await node(page, 'lone').click({ modifiers: ['Shift'] })
    await page.keyboard.press('Meta+g')
    await expect(card(page)).toBeVisible()
    if (!full) {
      await expect(page.locator('section [role=status]')).toHaveText(/group arrow was not moved/)
      await expect(card(page).locator('.tail')).toHaveCount(0)
      await expect(page.locator('.react-flow__node-frame .tail')).toHaveCount(1)
      await target.click()
      expect(await copyPath(page, app)).toBe(before)
      await page.keyboard.press('p')
      await pressUndo(page)
      await expect(card(page)).toHaveCount(0)
    } else {
      await expect(card(page)).toContainText('What are categories?')
      await expect(card(page).locator('.tail')).toHaveCount(1)
      await expect(page.getByText(/changed above/i).first()).toBeVisible()
      await target.click()
      expect(await copyPath(page, app)).toContain('MARK-lone')
    }
  }
})

for (const zoom of [1, 0.5]) {
  test(`Tab at ${zoom * 100}% can use a gap in the frame and creates an external prompt`, async ({
    tangent,
  }, info) => {
    const board = compactBoard(false)
    board.view.zoom = zoom
    board.blocks = board.blocks.filter((b) => b.id !== 'T').map((b) => ({ ...b, title: undefined }))
    seed(tangent.boards, board)
    const { page } = await tangent.launch()
    await card(page).click()
    await page.keyboard.press('Tab')
    const field = page.getByRole('textbox', { name: 'Block text' })
    await expect(field).toBeFocused()
    await field.fill('Summarise')
    await page.keyboard.press('Escape')
    await expect(edge(page)).toHaveCount(1)
    await page.mouse.move(310, 650)
    await page.screenshot({ path: info.outputPath(`tab-${zoom * 100}.png`) })
    await expand(page)
    await expect(page.locator('.react-flow__node-frame .tail')).toHaveCount(1)
    const path = edge(page).locator('.react-flow__edge-path')
    await expect(path).toHaveAttribute('d', /H.*V.*H/)
    await page.screenshot({ path: info.outputPath(`detour-${zoom * 100}.png`) })
    await tangent.quit()
    const saved = tangent.read()
    const child = saved.blocks.at(-1)
    expect(child).toMatchObject({ x: 352, y: 202, text: 'Summarise' })
    expect(saved.groups[0]?.arrows?.[0]?.to).toBe(child?.id)
    expect(saved.groups[0]?.blockIds).toEqual(['m01', 'm02'])
  })
}

async function dropOnCanvas(page: Page, x: number, y: number) {
  const bounds = await page.getByRole('region', { name: 'Canvas' }).boundingBox()
  if (!bounds) throw Error('Missing canvas')
  await page.getByRole('button', { name: 'Arrow', exact: true }).click()
  await card(page).hover()
  await page.mouse.down()
  await page.mouse.move(bounds.x + x, bounds.y + y, { steps: 8 })
  await page.mouse.up()
  await expect(page.getByRole('textbox', { name: 'Block text' })).toBeFocused()
}

test('body drop centres the new block and undo removes both block and group arrow', async ({
  tangent,
}) => {
  seed(tangent.boards, compactBoard(false))
  const { page } = await tangent.launch()
  await dropOnCanvas(page, 864, 308)
  await expect(edge(page)).toHaveCount(1)
  await expect.poll(() => tangent.read().blocks.at(-1)).toMatchObject({ x: 732, y: 308 })
  await page.keyboard.press('Escape')
  await pressUndo(page)
  await expect(edge(page)).toHaveCount(0)
  await expect(page.locator('.block')).toHaveCount(4)
  await pressRedo(page)
  await expect(edge(page)).toHaveCount(1)
  await tangent.quit()
  const saved = tangent.read()
  expect(saved.groups[0]?.arrows?.[0]?.to).toBe(saved.blocks.at(-1)?.id)
  expect(saved.groups[0]?.blockIds).toEqual(['m01', 'm02'])
})

for (const mode of ['tall', 'failed', 'running'] as const) {
  test(`group Tab and drop clear the rendered ${mode} member and run bounds`, async ({
    tangent,
  }) => {
    let board = compactBoard(false)
    board.blocks = board.blocks
      .filter((b) => ['m01', 'm02'].includes(b.id))
      .map((b) => ({
        ...b,
        title: undefined,
        text: b.id === 'm01' && mode === 'tall' ? 'Tall '.repeat(90) : b.text,
        y: b.id === 'm01' ? 70 : 610,
      }))
    board.arrows = []
    if (mode === 'failed') {
      const choice = { login: { kind: 'native' } } as const
      board = apply(board, {
        type: 'batch',
        commands: [
          {
            type: 'startRun',
            id: 'failed',
            agent: 'claude',
            blockId: 'm01',
            choice,
            slot: 0,
            startedAt: note.createdAt,
          },
          {
            type: 'finishRun',
            result: {
              type: 'failed',
              runId: 'failed',
              choice,
              profile: '',
              cwd: '',
              endedAt: note.createdAt,
              error: 'Offline. '.repeat(38),
            },
          },
        ],
      }).board
    }
    if (mode === 'running') board.groups = board.groups.map((g) => ({ ...g, collapsed: false }))
    seed(tangent.boards, board)
    const { page } = await tangent.launch()
    if (mode === 'running') {
      await node(page, 'm01').click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Run agy' }).click()
      await expect(page.locator('.run-card')).toBeVisible()
      await page.getByRole('button', { name: 'Collapse', exact: true }).click()
    }
    await card(page).click()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('textbox', { name: 'Block text' })).toBeFocused()
    await page.keyboard.press('Escape')
    await dropOnCanvas(page, 484, mode === 'failed' ? 294 : 220)
    await page.keyboard.press('Escape')
    await expand(page)
    await expect(page.locator('.block')).toHaveCount(4)
    if (mode !== 'tall') await expect(page.locator('.run-card')).toBeVisible()
    const boxes = await page
      .locator('.block,.run-card')
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().toJSON()))
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        expect(
          a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
        ).toBe(true)
    await expect(edge(page)).toHaveCount(2)
    await tangent.quit()
    expect(tangent.read().groups[0]?.blockIds).toEqual(['m01', 'm02'])
  })
}

test('a frame is transparent to box selection, member Tab and double-click', async ({
  tangent,
}) => {
  const board = compactBoard()
  board.blocks = board.blocks.map((b) =>
    b.id === 'm02' ? { ...b, x: 740 } : b.id === 'T' ? { ...b, y: 575 } : b,
  )
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await expand(page)
  const frame = page.locator('.react-flow__node-frame')
  await expect(frame).toHaveCSS('pointer-events', 'none')
  await expect(page.locator('.react-flow__minimap-node.frame')).toHaveCSS('display', 'none')
  const m = await node(page, 'm01').boundingBox()
  if (!m) throw Error('Missing member')
  await drag(page, m.x - 5, m.y - 4, m.width + 18, m.height + 12)
  await expect(node(page, 'm01')).toHaveClass(/selected/)
  await expect(frame).not.toHaveClass(/selected/)
  await page.keyboard.press('Tab')
  const editor = page.getByRole('textbox', { name: 'Block text' })
  await expect(editor).toBeFocused()
  await expect.poll(() => tangent.read().blocks.at(-1)?.x).toBe(352)
  await page.keyboard.press('Escape')
  await page.mouse.dblclick(m.x + 310, m.y + 185)
  await expect(editor).toBeFocused()
  await tangent.quit()
  const saved = tangent.read()
  expect(saved.blocks).toHaveLength(8)
  expect(saved.groups[0]?.blockIds).toEqual(['m01', 'm02'])
})

test('fit selection frames the card and prompt, arrange ranks the prompt below the members', async ({
  tangent,
}, info) => {
  const board = compactBoard()
  board.view.zoom = 0.5
  seed(tangent.boards, board)
  const { page } = await tangent.launch()
  await card(page).click()
  await node(page, 'T').click({ modifiers: ['Shift'] })
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(2)
  await page.keyboard.press('Shift+Digit2')
  await expect(page.getByLabel('Zoom')).not.toHaveText('50%')
  await expect(card(page)).toBeInViewport()
  await expect(node(page, 'T')).toBeInViewport()
  await page.screenshot({ path: info.outputPath('fit.png') })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Auto arrange board' }).click()
  await expect.poll(() => tangent.read().blocks.find((b) => b.id === 'T')?.y).not.toBe(304)
  await tangent.quit()
  const saved = tangent.read()
  const target = saved.blocks.find((b) => b.id === 'T')
  expect(target?.y).toBeGreaterThan(
    Math.max(...saved.blocks.filter((b) => b.id.startsWith('m')).map((b) => b.y)),
  )
})

test('a member link beside the group sends one copy at overview zoom and Path reveals the member', async ({
  tangent,
}, info) => {
  const board = groupBoard()
  board.arrows.push({ id: 'also', from: 'm01', to: 'T' })
  board.view.zoom = 0.5
  seed(tangent.boards, board)
  const { page, app } = await tangent.launch()
  const direct = page.locator('.react-flow__edge[data-id="also"]')
  await expect(direct).toHaveCount(0)
  await node(page, 'T').click()
  await expect(card(page).locator('.tail.lit')).toHaveCount(1)
  await page.mouse.move(300, 700)
  await page.screenshot({ path: info.outputPath('overview-lit.png') })
  expect(await copyPath(page, app)).toBe(json)
  await page.locator('.path-text').filter({ hasText: 'MARK-m01' }).click()
  await expect(node(page, 'm01')).toHaveClass(/selected/)
  await expect(direct).toHaveCount(1)
  await expect(edge(page)).toHaveCount(1)
})

test('a pending group reply cannot steal selection or commit after Escape', async ({ tangent }) => {
  seed(tangent.boards, compactBoard(false))
  const { page } = await tangent.launch()
  await card(page).click()
  // Hold the browser's layout barrier, leaving the real measurement component mounted.
  await page.evaluate(() => {
    let release = () => {}
    const ready = new Promise<FontFaceSet>((resolve) => {
      release = () => resolve(document.fonts)
    })
    Object.defineProperty(document.fonts, 'ready', { configurable: true, value: ready })
    Reflect.set(window, 'releaseFonts', release)
  })
  await page.keyboard.press('Tab')
  await expect(page.locator('.answer-stack')).toHaveCount(1)
  await node(page, 'T').click()
  await expect(page.locator('.answer-stack')).toHaveCount(0)
  await card(page).click()
  await page.keyboard.press('Tab')
  await expect(page.locator('.answer-stack')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(page.locator('.answer-stack')).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window, 'releaseFonts')())
  await tangent.quit()
  expect(tangent.read().blocks).toHaveLength(6)
  expect(tangent.read().groups[0]?.arrows).toBeUndefined()
})

test('a drop at 50% clears a failed run anchored at a previous detail height', async ({
  tangent,
}) => {
  const board = compactBoard(false)
  board.blocks = board.blocks
    .filter((b) => b.id.startsWith('m'))
    .map((b) => ({ ...b, title: undefined }))
  board.arrows = []
  board.groups = board.groups.map((g) => ({ ...g, collapsed: false }))
  // Three zoom-out steps of 1.2 bring the view from detail to 50%.
  board.view.zoom = 0.864
  const choice = { login: { kind: 'native' } } as const
  seed(
    tangent.boards,
    apply(board, {
      type: 'batch',
      commands: [
        {
          type: 'startRun',
          agent: 'claude',
          id: 'prior',
          blockId: 'm01',
          choice,
          slot: 1,
          promptHeight: 226,
          startedAt: note.createdAt,
        },
        {
          type: 'finishRun',
          result: {
            type: 'failed',
            runId: 'prior',
            choice,
            cwd: '',
            profile: '',
            error: 'Offline',
            endedAt: note.createdAt,
          },
        },
      ],
    }).board,
  )
  const { page } = await tangent.launch()
  const pending = page.locator('.run-card')
  // Tab measures a short edited prompt synchronously. Undo the temporary child.
  await node(page, 'm01').click()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: 'Block text' })).toBeFocused()
  await page.keyboard.press('Escape')
  await pressUndo(page)
  await expect(pending).toHaveCSS('top', '188px')
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+Minus')
  await expect(page.getByLabel('Zoom')).toHaveText('50%')
  await node(page, 'm01').dblclick()
  await page
    .getByRole('textbox', { name: 'Block text' })
    .fill(Array.from({ length: 10 }, (_, i) => `Line ${i}`).join('\n'))
  await page.keyboard.press('Escape')
  await expect(pending).toHaveCSS('top', '188px')
  const box = await pending.boundingBox()
  const canvas = await page.getByRole('region', { name: 'Canvas' }).boundingBox()
  if (!box || !canvas) throw Error('Missing run rectangle')
  await page.getByRole('button', { name: 'Collapse', exact: true }).click()
  await dropOnCanvas(page, box.x + box.width / 2 - canvas.x, box.y + 4 - canvas.y)
  await page.getByRole('textbox', { name: 'Block text' }).fill('Outside')
  await page.keyboard.press('Escape')
  await expand(page)
  const child = await page.locator('.block').filter({ hasText: 'Outside' }).boundingBox()
  const run = await pending.boundingBox()
  if (!child || !run) throw Error('Missing expanded bounds')
  expect(
    child.x >= run.x + run.width ||
      child.x + child.width <= run.x ||
      child.y >= run.y + run.height ||
      child.y + child.height <= run.y,
  ).toBe(true)
})
