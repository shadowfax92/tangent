/** Hidden Electron coverage of the canvas across input, document history and relaunch. */
import { expect, type Page } from '@playwright/test'
import type { Board } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'
import { example, note } from '../fixtures'
import { drag, test } from './app'

async function start(page: Page, text = 'Topic') {
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await page.keyboard.press('c')
  await page.mouse.click(570, 130)
  await expect(page.getByRole('textbox')).toBeFocused()
  await page.keyboard.type(text)
}

async function writeChild(page: Page, text: string) {
  const field = page.getByRole('textbox')
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('')
  await field.fill(text)
  await page.keyboard.press('Escape')
}

function graph(board: Board) {
  const names = new Map(board.blocks.map((b) => [b.id, b.text]))
  return board.arrows.map((a) => [names.get(a.from), names.get(a.to)])
}

test('fork three ways with Tab and a dot, merge by dragging, then reopen', async ({
  tangent,
}, info) => {
  const { page } = await tangent.launch()
  const blocks = page.locator('.block')
  const edges = page.locator('.react-flow__edge')
  await start(page)
  await expect(page.locator('.edit-hint')).toHaveText(/⌘↵ run.*Tab block below.*Esc done/i)
  await page.keyboard.press('Tab')
  await writeChild(page, 'First')
  await blocks.first().click()
  await page.keyboard.press('Tab')
  await writeChild(page, 'Second')
  expect(await blocks.nth(1).boundingBox()).toMatchObject({ x: 570, y: 222 })
  expect(await blocks.nth(2).boundingBox()).toMatchObject({ x: 866, y: 222 })
  await expect(edges).toHaveCount(2)
  await blocks.first().hover()
  const dot = blocks.first().locator('.arrow-dot.react-flow__handle-left')
  await dot.hover()
  await page.mouse.down()
  await page.mouse.move(406, 222, { steps: 8 })
  await expect(page.getByText('Release to connect')).toBeVisible()
  await page.mouse.up()
  await writeChild(page, 'Third')
  await expect(edges).toHaveCount(3)
  await page.keyboard.press('a')
  await drag(page, 970, 244, 28, 196)
  await writeChild(page, 'Merge')
  await page.keyboard.press('a')
  await page.mouse.move(700, 242)
  await page.mouse.down()
  await page.mouse.move(965, 450, { steps: 8 })
  await expect(page.locator('.react-flow__connection-path')).toHaveAttribute(
    'marker-end',
    /active-head/,
  )
  await page.screenshot({ path: info.outputPath('connecting.png') })
  await page.mouse.up()
  await expect(edges).toHaveCount(5)
  await page.keyboard.press('Meta+z')
  await expect(edges).toHaveCount(4)
  await page.keyboard.press('Shift+Meta+z')
  await expect(edges).toHaveCount(5)
  await tangent.quit()
  expect(graph(tangent.read())).toEqual([
    ['Topic', 'First'],
    ['Topic', 'Second'],
    ['Topic', 'Third'],
    ['Second', 'Merge'],
    ['First', 'Merge'],
  ])
  const reopened = await tangent.launch()
  await expect(reopened.page.locator('.block')).toHaveText([
    'Topic',
    'First',
    'Second',
    'Third',
    'Merge',
  ])
  await expect(reopened.page.locator('.react-flow__edge-path[marker-end]')).toHaveCount(5)
  await reopened.page.screenshot({ path: info.outputPath('reopened.png') })
})

test('refusals leave undo intact, edges follow moves and can be deleted independently', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await start(page)
  await page.keyboard.press('Tab')
  await writeChild(page, 'Child')
  const path = page.locator('.react-flow__edge-path')
  await expect(path).toHaveAttribute('marker-end', /active-head/)
  await page.keyboard.press('Escape')
  await expect(path).toHaveAttribute('marker-end', /arrow-head/)
  await page.getByRole('button', { name: 'Arrow' }).click()
  for (const [y, dy, message] of [
    [150, 90, /already exists/],
    [240, -90, /loop/],
    [150, 0, /itself/],
  ] as const) {
    await drag(page, 640, y, 40, dy)
    await expect(page.locator('section [role="status"]')).toHaveText(message)
    await expect(path).toHaveCount(1)
  }
  await page.keyboard.press('v')
  const straight = await path.getAttribute('d')
  await drag(page, 640, 150, -50, 0)
  await expect(path).not.toHaveAttribute('d', straight ?? '')
  await page.keyboard.press('Meta+z')
  await expect(path).toHaveAttribute('d', straight ?? '')
  await drag(page, 640, 240, 0, 90)
  await expect(path).not.toHaveAttribute('d', straight ?? '')
  // A perfectly vertical SVG path has zero layout width. Click on its visible stroke.
  await page.mouse.move(702, 240, { steps: 4 })
  await page.mouse.down()
  await page.mouse.up()
  await expect(page.locator('.react-flow__edge.selected')).toHaveCount(1)
  await page.keyboard.press('Backspace')
  await expect(path).toHaveCount(0)
  await expect(page.locator('.block')).toHaveCount(2)
  await page.keyboard.press('Meta+z')
  await expect(path).toHaveCount(1)
  await page.keyboard.press('Meta+z')
  await expect(path).toHaveAttribute('d', straight ?? '')
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.block').last()).toHaveText('')
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.block')).toHaveCount(1)
  await expect(path).toHaveCount(0)
})

test('selection by Shift, box and Cmd+A moves or removes all selected elements as one', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await start(page)
  await page.keyboard.press('Tab')
  await writeChild(page, 'First')
  await page.getByText('Topic').click()
  await page.keyboard.press('Tab')
  await writeChild(page, 'Second')
  const selected = page.locator('.react-flow__node.selected')
  const edges = page.locator('.react-flow__edge')
  await page.keyboard.press('Escape')
  await expect(selected).toHaveCount(0)
  await page.getByText('First', { exact: true }).click()
  await page.getByText('Second').click({ modifiers: ['Shift'] })
  await expect(selected).toHaveCount(2)
  await drag(page, 600, 240, 0, 60)
  await expect.poll(() => selected.first().boundingBox()).toMatchObject({ y: 282 })
  expect(await selected.last().boundingBox()).toMatchObject({ y: 282 })
  await page.keyboard.press('Meta+z')
  await expect.poll(() => selected.first().boundingBox()).toMatchObject({ y: 222 })
  expect(await selected.last().boundingBox()).toMatchObject({ y: 222 })
  await page.keyboard.press('Escape')
  await page.mouse.move(550, 208)
  await page.mouse.down()
  await page.mouse.move(1150, 300, { steps: 6 })
  await expect(page.locator('.react-flow__selection')).toBeVisible()
  await page.mouse.up()
  await expect(selected).toHaveCount(2)
  await page.keyboard.press('Delete')
  await expect(page.locator('.block')).toHaveText(['Topic'])
  await expect(edges).toHaveCount(0)
  await page.keyboard.press('Meta+z')
  await expect(edges).toHaveCount(2)
  await page.keyboard.press('Meta+a')
  await expect(selected).toHaveCount(3)
  await expect(page.locator('.react-flow__edge.selected')).toHaveCount(2)
  await page.keyboard.press('Backspace')
  await expect(page.locator('.block')).toHaveCount(0)
  await expect(edges).toHaveCount(0)
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.block')).toHaveText(['Topic', 'First', 'Second'])
  await expect(edges).toHaveCount(2)
})

test('tool keys, help, hand pan and a dot with Hand active respect text editing', async ({
  tangent,
}, info) => {
  const { page } = await tangent.launch()
  const tools = page.getByRole('toolbar').getByRole('button')
  await expect(tools).toHaveText(['V', 'C', 'A', 'I', 'H', 'Auto arrange'])
  await expect(tools.nth(3)).toBeEnabled()
  for (const [index, key] of [
    [2, 'a'],
    [1, 'c'],
    [4, 'h'],
    [0, 'v'],
  ] as const) {
    await page.keyboard.press(key)
    await expect(tools.nth(index)).toHaveAttribute('aria-pressed', 'true')
  }
  await start(page, 'vcaih?')
  await expect(page.getByRole('textbox')).toHaveValue('vcaih?')
  await expect(tools.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('?')
  const help = page.getByRole('dialog')
  await expect(help).toBeVisible()
  await expect(help).toContainText('Block below')
  await expect(
    help.locator('.shortcut').filter({ hasText: 'New board' }).locator('kbd'),
  ).toHaveText('⌘N')
  await expect(help).toContainText('Collapse selection')
  await expect(help).toContainText('Image')
  await expect(help).toContainText('⌘Y')
  await expect(
    help.locator('.shortcut').filter({ hasText: 'Path panel' }).locator('kbd'),
  ).toHaveText('P')
  await expect(
    help.locator('.shortcut').filter({ hasText: 'Run selected' }).locator('kbd'),
  ).toHaveText('⌘↵')
  await expect(help.locator('.shortcut').filter({ hasText: 'Stop all' }).locator('kbd')).toHaveText(
    '⌘.',
  )
  await page.keyboard.press('a')
  await expect(tools.first()).toHaveAttribute('aria-pressed', 'true')
  await page.screenshot({ path: info.outputPath('shortcuts.png') })
  await page.keyboard.press('Escape')
  await expect(help).toHaveCount(0)
  await page.getByRole('button', { name: 'Hand' }).click()
  await drag(page, 425, 180, 60, 80)
  await expect.poll(() => page.locator('.block').boundingBox()).toMatchObject({ x: 630, y: 210 })
  await drag(page, 762, 255, 0, 100)
  await expect(page.getByRole('textbox')).toBeFocused()
  await expect(page.locator('.react-flow__edge')).toHaveCount(1)
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.block')).toHaveCount(1)
  await expect(page.locator('.react-flow__edge')).toHaveCount(0)
  await page.keyboard.press('Meta+z')
  await expect.poll(() => page.locator('.block').boundingBox()).toMatchObject({ x: 570, y: 130 })
})

test('plain editing round-trips a Markdown title, formatted body and hidden lines', async ({
  tangent,
}, info) => {
  const { page } = await tangent.launch()
  await start(page, '# Branches')
  await page.keyboard.press('Enter')
  await page.keyboard.type('**Bold** and *italic*')
  const field = page.getByRole('textbox')
  await expect(field).toHaveValue('# Branches\n**Bold** and *italic*')
  const body = `**Bold** and *italic*\n\n- One\n- Two\n\n${'Another line\n'.repeat(14)}Last line`
  const raw = `# Branches\n${body}`
  await field.fill(raw)
  await page.keyboard.press('Escape')
  const text = page.locator('.text')
  await expect(text.getByRole('heading')).toHaveText('Branches')
  await expect(text.locator('strong')).toHaveText('Bold')
  await expect(text.locator('em')).toHaveText('italic')
  await expect(text.locator('li')).toHaveText(['One', 'Two'])
  expect((await text.boundingBox())?.height).toBe(240)
  await page.screenshot({ path: info.outputPath('markdown.png') })
  await page.getByRole('button', { name: 'more' }).click()
  expect((await text.boundingBox())?.height).toBeGreaterThan(240)
  await expect(text).toContainText('Last line')
  await text.dblclick()
  await expect(field).toHaveValue(raw)
  await field.fill('Plain')
  await page.keyboard.press('Meta+z')
  await expect(field).toHaveValue(raw)
  await tangent.quit()
  expect(tangent.read().blocks[0]).toMatchObject({ title: 'Branches', text: body })
})

test('fixture renders the three agent marks and a reply below an answer', async ({
  tangent,
}, info) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const initial = store.load()
  const agents = ['claude', 'codex', 'agy'] as const
  const [run] = example.runs
  if (!run) throw new Error('Missing fixture run')
  const answers = [
    [
      'A chemical system that evolves',
      "NASA's working definition. It needs metabolism, heredity and a boundary.",
    ],
    [
      'Order that feeds on energy',
      'Schrödinger: living matter stays far from equilibrium by feeding on order around it.',
    ],
    [
      'Information that copies itself',
      'A pattern is alive when it stores information and makes imperfect copies of itself.',
    ],
  ] as const
  store.save({
    ...initial,
    blocks: [
      { ...note, text: 'What is life?', x: 352, y: 32 },
      ...agents.map((agent, slot) => ({
        ...note,
        id: agent,
        author: 'ai' as const,
        x: 56 + 296 * slot,
        y: 124,
        title: answers[slot]?.[0],
        text: answers[slot]?.[1] ?? '',
        runId: agent,
      })),
    ],
    arrows: agents.map((agent) => ({ id: agent, from: note.id, to: agent })),
    runs: agents.map((agent, slot) => ({
      ...run,
      id: agent,
      agent,
      slot,
      outputs: [{ blockId: agent, rev: 1 }],
    })),
  })
  store.flush()
  store.rename(initial.id, 'What is life?')
  const { page } = await tangent.launch()
  await expect(page.locator('header h1')).toHaveText('What is life?')
  const blocks = page.locator('.block')
  await expect(blocks.first()).toHaveCSS('background-color', 'rgb(11, 11, 12)')
  await expect(blocks.first()).toHaveCSS('border-color', 'rgb(105, 109, 118)')
  await expect(blocks.nth(1)).toHaveCSS('background-color', 'rgb(24, 25, 28)')
  await expect(blocks.locator('.agent')).toHaveText([...agents])
  expect(
    await blocks.locator('.agent').evaluateAll((elements) =>
      elements.map((element) => {
        const mark = getComputedStyle(element, '::before')
        return [mark.borderRadius, mark.clipPath]
      }),
    ),
  ).toEqual([
    ['50%', 'none'],
    ['1px', 'none'],
    ['1px', expect.stringContaining('polygon')],
  ])
  await blocks.nth(3).click()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox')).toBeFocused()
  await page.keyboard.type('Where do these two disagree?')
  await expect(page.locator('.react-flow__edge')).toHaveCount(4)
  await page.mouse.move(480, 500)
  await page.screenshot({ path: info.outputPath('agents.png') })
  await tangent.quit()
  expect(tangent.read().blocks.at(-1)?.author).toBe('user')
})

test('dragging a dot connects whole blocks in any tool and Escape cancels the gesture', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await start(page)
  await page.keyboard.press('Escape')
  await page.mouse.dblclick(940, 130)
  await writeChild(page, 'Beside')
  const edges = page.locator('.react-flow__edge-path')
  for (const key of ['v', 'c', 'h', 'a']) {
    await page.keyboard.press(key)
    await drag(page, 833, 153, 200, 0)
    await expect(edges).toHaveCount(1)
    await expect(page.locator('.block')).toHaveCount(2)
    await page.keyboard.press('Meta+z')
    await expect(edges).toHaveCount(0)
  }
  await page.mouse.move(640, 150)
  await page.mouse.down()
  await page.mouse.move(710, 360, { steps: 5 })
  await expect(page.locator('.react-flow__connection-path')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(page.locator('.react-flow__connection-path')).toHaveCount(0)
  await page.mouse.up()
  await expect(edges).toHaveCount(0)
  await expect(page.locator('.block')).toHaveCount(2)
})

test('Tab reveals the next editor at the bottom of the window and undo restores the view', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await page.mouse.dblclick(500, 790)
  await writeChild(page, 'Low')
  await page.keyboard.press('Tab')
  const field = page.getByRole('textbox')
  await expect(field).toBeFocused()
  await expect(field).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.edit-hint')).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Meta+z')
  await expect.poll(() => page.locator('.block').boundingBox()).toMatchObject({ x: 500, y: 790 })
  await tangent.quit()
  expect(tangent.read().view).toEqual({ x: 0, y: 0, zoom: 1 })
  expect(tangent.read().arrows).toHaveLength(0)
})

test('Cmd+N opens one clean board and switching back restores the connected blocks', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await start(page)
  await page.keyboard.press('Tab')
  await writeChild(page, 'Child')
  await page.keyboard.press('Meta+n')
  await expect(page.getByRole('textbox', { name: 'Board name' })).toBeFocused()
  await page.keyboard.type('vcaih?')
  await page.keyboard.press('Enter')
  await expect(page.locator('header h1')).toHaveText('vcaih?')
  await expect(page.locator('.board-name span')).toHaveText(['vcaih?', 'Untitled'])
  await expect(page.getByRole('button', { name: 'Select', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.block')).toHaveCount(0)
  await expect(page.locator('.react-flow__edge')).toHaveCount(0)
  const original = page.getByRole('button', { name: 'Untitled', exact: true })
  await expect(original.locator('small')).toHaveText('2')
  await original.click()
  await expect(page.locator('.block')).toHaveText(['Topic', 'Child'])
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.react-flow__edge')).toHaveCount(1)
  await expect(page.locator('.block')).toHaveText(['Topic', 'Child'])
})

test('double-clicking a table cell edits the original Markdown through undo and reopen', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await page.emulateMedia({ colorScheme: 'light' })
  const table = 'Name | Units\n:--- | ---:\n`Elm \\| Ash` | 870'
  const raw = [
    '# Shifts\nA | B with *emphasis*.',
    table,
    'Broken | row\n--- | --- | ---',
    `\`\`\`md\n${table}\n\`\`\``,
  ].join('\n\n')
  await start(page, '')
  const field = page.getByRole('textbox')
  await field.fill(raw)
  await page.keyboard.press('Escape')
  const block = page.locator('.block')
  await expect(block.getByRole('table')).toHaveCount(1)
  await expect(block.locator('td code')).toHaveText('Elm | Ash')
  await expect(block.locator('em')).toHaveText('emphasis')
  await expect(block.locator('p').last()).toHaveText('Broken | row\n--- | --- | ---')
  await expect(block.locator('pre code')).toHaveText(table)
  await block.getByRole('cell', { name: '870' }).dblclick()
  await expect(field).toHaveValue(raw)
  await field.fill(raw.replace('870', '900'))
  await page.keyboard.press('Escape')
  await expect(block.getByRole('cell', { name: '900' })).toBeVisible()
  await page.keyboard.press('Meta+z')
  await expect(block.getByRole('cell', { name: '870' })).toBeVisible()
  await tangent.quit()
  const next = await tangent.launch()
  await next.page.getByRole('cell', { name: '870' }).dblclick()
  await expect(next.page.getByRole('textbox')).toHaveValue(raw)
})
