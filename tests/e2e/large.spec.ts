/** Hidden-window exercises for groups, zoom, app appearance and visible-only rendering. */
import { execFileSync } from 'node:child_process'
import { expect, type Page } from '@playwright/test'
import { apply } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'
import { deliver, prepareOutput } from '../../src/runner/results'
import { example, note, tallPrompt } from '../fixtures'
import { themeButton, themeMenu, themeOption } from './theme'
import { drag, test } from './app'

function branch(root: string, zoom = 1) {
  const store = new BoardStore(root, (error) => {
    throw error
  })
  const initial = store.create()
  const [run] = example.runs
  if (!run) throw new Error('Missing run fixture')
  store.save({
    ...initial,
    view: { x: 0, y: 0, zoom },
    blocks: [
      { ...note, text: 'What is life?', x: 352, y: 32 },
      {
        ...note,
        id: 'a',
        author: 'ai',
        title: 'A chemical system that evolves',
        text: 'NASA’s working definition. It needs metabolism, heredity and a boundary.',
        runId: 'compare',
        x: 56,
        y: 124,
      },
      { ...note, id: 'b', text: 'Is a virus alive?\nCompare both definitions.', x: 56, y: 320 },
      {
        ...note,
        id: 'c',
        author: 'ai',
        title: 'Not on its own',
        text: 'Outside a host it is inert chemistry.',
        runId: 'reply',
        x: 56,
        y: 470,
      },
      {
        ...note,
        id: 'sibling',
        author: 'ai',
        title: 'Order that feeds on energy',
        text: 'Living matter stays far from equilibrium by feeding on order around it.',
        runId: 'other',
        x: 352,
        y: 124,
      },
    ],
    arrows: [
      { id: 'in', from: note.id, to: 'a' },
      { id: 'inside', from: 'a', to: 'b' },
      { id: 'out', from: 'b', to: 'c' },
      { id: 'other', from: note.id, to: 'sibling' },
    ],
    runs: [
      { ...run, outputs: [{ blockId: 'a', rev: 1 }] },
      { ...run, id: 'reply', blockId: 'b', agent: 'codex', outputs: [{ blockId: 'c', rev: 1 }] },
      { ...run, id: 'other', agent: 'codex', outputs: [{ blockId: 'sibling', rev: 1 }] },
    ],
  })
  store.flush()
  store.rename(initial.id, 'What is life?')
}

async function afterPaint(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  )
}

// Check the measured card. Its initial estimated anchors can briefly draw both
// arrows even if React Flow loses them on the first ResizeObserver callback.
async function expectCrossingArrows(page: Page) {
  await afterPaint(page)
  await expect(page.locator('.react-flow__edge-path')).toHaveCount(3)
  await expect(page.locator('.react-flow__edge[data-id="inside"]')).toHaveCount(0)
}

test('box-collapse, rename, light both crossing arrows, drag, relaunch, expand and ungroup', async ({
  tangent,
}, info) => {
  branch(tangent.boards)
  const { page } = await tangent.launch()
  const nodes = page.locator('.react-flow__node')
  await expect(nodes).toHaveCount(5)
  await drag(page, 245, 150, 300, 315)
  await expect(nodes.filter({ has: page.locator('[data-selected="true"]') })).toHaveCount(2)
  await page.getByRole('button', { name: /Collapse/ }).click()
  const card = page.locator('.group-card')
  await expect(card.locator('strong')).toHaveText('A chemical system that evolves')
  await expect(card.locator('.group-status')).toHaveText('2 blocks · all done')
  await expectCrossingArrows(page)
  await card.click({ button: 'right' })
  await expect(page.locator('.run-menu, .run-bar').filter({ visible: true })).toHaveCount(0)
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-card')).toHaveCount(0)
  await card.hover()
  await card.getByRole('button', { name: 'Rename group' }).click()
  const name = page.getByRole('textbox', { name: 'Group title' })
  await name.fill('Origin of life')
  await name.press('Enter')
  await expect(card).toContainText('Origin of life')
  await page.keyboard.press('Meta+z')
  await expect(card).toContainText('A chemical system')
  await page.keyboard.press('Meta+Shift+z')
  await page.getByText('Not on its own').click()
  await expect(card).toHaveCSS('border-color', 'rgb(255, 176, 0)')
  await expect(page.locator('.react-flow__edge.on-path .react-flow__edge-path')).toHaveCount(2)
  await page.keyboard.press('p')
  await expect(page.locator('.path-message')).toHaveCount(4)
  await expect(page.locator('.path-list')).toContainText('Compare both definitions.')
  await page.screenshot({ path: info.outputPath('lit-card.png') })
  await page.keyboard.press('p')
  await drag(page, 315, 195, 100, 40)
  await expect.poll(() => card.boundingBox()).toMatchObject({ x: 372, y: 212 })
  await page.keyboard.press('Meta+z')
  await expect.poll(() => card.boundingBox()).toMatchObject({ x: 272, y: 172 })
  await page.keyboard.press('Meta+Shift+z')
  await expect.poll(() => card.boundingBox()).toMatchObject({ x: 372, y: 212 })
  await tangent.quit()
  const saved = tangent.read()
  expect(saved.groups).toMatchObject([{ title: 'Origin of life', collapsed: true }])
  expect(saved.blocks.slice(1, 3)).toMatchObject([
    { x: 156, y: 164 },
    { x: 156, y: 360 },
  ])
  expect(saved.arrows).toHaveLength(4)

  const { page: next } = await tangent.launch()
  const restored = next.locator('.group-card')
  await expect(restored).toContainText('Origin of life')
  await expectCrossingArrows(next)
  await restored.dblclick()
  await expect(next.locator('.group-outline')).toContainText('Origin of life')
  await expect(next.locator('.block')).toHaveCount(5)
  await expect(next.locator('.react-flow__edge-path')).toHaveCount(4)
  await expect
    .poll(() => next.locator('[data-id="b"] .block').boundingBox())
    .toMatchObject({ x: 372, y: 408 })
  await next.getByRole('button', { name: 'Collapse', exact: true }).click()
  await restored.click()
  await next.keyboard.press('Meta+Shift+g')
  await next.getByRole('button', { name: 'Ungroup' }).click()
  await expect(next.locator('.group-outline')).toHaveCount(0)
  await next.keyboard.press('Meta+z')
  await expect(next.locator('.group-outline')).toHaveCount(1)
  await next.keyboard.press('Meta+Shift+z')
  await tangent.quit()
  expect(tangent.read()).toEqual({ ...saved, groups: [] })
})

test('at 50% compact labels, keyboard grouping, undo, zoom menu and shortcuts', async ({
  tangent,
}, info) => {
  branch(tangent.boards, 0.5)
  const { page } = await tangent.launch()
  const zoom = page.getByLabel('Zoom')
  await expect(zoom).toHaveText('50%')
  await expect(page.locator('.block-label')).toHaveText([
    'What is life?',
    'A chemical system that evolves',
    'Is a virus alive?',
    'Not on its own',
    'Order that feeds on energy',
  ])
  await expect(page.locator('.markdown')).toHaveCount(0)
  await expect(page.locator('.block-label').first()).toHaveCSS('font-size', '22px')
  await page.getByText('Is a virus alive?').click()
  await page.getByText('A chemical system that evolves').click({ modifiers: ['Shift'] })
  await expect(page.getByRole('button', { name: /Collapse/ })).toBeInViewport()
  await page.screenshot({ path: info.outputPath('selection.png') })
  await page.keyboard.press('Meta+g')
  await expect(page.locator('.group-card')).toBeVisible()
  await expectCrossingArrows(page)
  const card = await page.locator('.group-card').boundingBox()
  const sibling = await page.locator('[data-id="sibling"] .block').boundingBox()
  if (!card || !sibling) throw new Error('Missing adjacent branch')
  expect(card.x + card.width).toBeLessThan(sibling.x)
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.block')).toHaveCount(5)
  await page.keyboard.press('Meta+Shift+z')
  await page.locator('.group-card').dblclick()
  await expect(page.locator('.group-outline')).toHaveCount(1)
  await zoom.click()
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await expect(zoom).toHaveText('60%')
  // Zooming around the viewport centre can move the top block offscreen.
  await expect(page.locator('.block-label')).toHaveCount(0)
  await expect(
    page.locator('.markdown').filter({ hasText: 'Compare both definitions.' }),
  ).toBeVisible()
  await zoom.click()
  await page.getByRole('button', { name: 'Zoom out' }).click()
  await expect(zoom).toHaveText('50%')
  await page.keyboard.press('Meta+0')
  await expect(zoom).toHaveText('100%')
  await zoom.click()
  await page.getByRole('button', { name: /Fit board/ }).click()
  await expect(zoom).not.toHaveText('100%')
  await expect(page.locator('.block')).toHaveCount(5)
  await zoom.click()
  await page.getByRole('button', { name: /100%/ }).click()
  await expect(zoom).toHaveText('100%')
})

test('at half zoom a pending answer shows a readable timer and can still be stopped', async ({
  tangent,
}) => {
  branch(tangent.boards, 0.5)
  const { page } = await tangent.launch()
  await page.getByText('Is a virus alive?').click()
  await page.keyboard.press('Meta+Enter')
  const card = page.locator('.run-card')
  await expect(card).toContainText(/Running ·\s*0:0\d/)
  expect(await card.boundingBox()).toMatchObject({ width: 132, height: 44 })
  await expect(card.locator('time')).toHaveCSS('font-size', '22px')
  await card.getByRole('button', { name: 'Stop Claude' }).click()
  await expect(card).toHaveCount(0)
  await expect.poll(() => tangent.read().runs.at(-1)?.status).toBe('cancelled')
})

const lightTheme = { source: 'light', dark: false, checked: ['Light'] }

test('the header saves an explicit choice across relaunch and shows live System brightness', async ({
  tangent,
}, info) => {
  branch(tangent.boards, 0.5)
  const before = tangent.read()
  const { app, page } = await tangent.launch()
  const toggle = themeButton(page)
  await expect(toggle).toHaveAccessibleName('Theme · Dark')
  await page.screenshot({ path: info.outputPath('dark.png') })
  await toggle.click()
  await themeOption(page, 'Light').click()
  await expect(toggle).toHaveAccessibleName('Theme · Light')
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  expect(await themeMenu(app)).toEqual(lightTheme)
  await expect(page.getByLabel('Zoom')).toHaveText('50%')
  await tangent.quit()
  expect(tangent.read()).toEqual(before)

  const next = await tangent.launch()
  const restored = themeButton(next.page)
  await expect(restored).toHaveAccessibleName('Theme · Light')
  expect(await themeMenu(next.app)).toEqual(lightTheme)
  await next.page.screenshot({ path: info.outputPath('light.png') })
  await themeMenu(next.app, { select: 'Dark' })
  await expect(restored).toHaveAccessibleName('Theme · Dark')
  const system = await themeMenu(next.app, { select: 'System' })
  expect(system.checked).toEqual(['System'])
  await expect(restored).toHaveAccessibleName(`Theme · System (${system.dark ? 'Dark' : 'Light'})`)
  await restored.click()
  const opposite = system.dark ? 'Light' : 'Dark'
  await themeOption(next.page, opposite).click()
  await expect(restored).toHaveAccessibleName(`Theme · ${opposite}`)
  expect(await themeMenu(next.app)).toEqual({
    source: system.dark ? 'light' : 'dark',
    dark: !system.dark,
    checked: [system.dark ? 'Light' : 'Dark'],
  })
})

test('the theme button supports keyboard activation and a click preserves the editor caret', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  const toggle = themeButton(page)
  await page.getByRole('button', { name: 'Hand' }).focus()
  await page.keyboard.press('Tab')
  await expect(toggle).toBeFocused()
  await page.keyboard.down('Space')
  await expect(page.getByRole('region', { name: 'Canvas' })).toHaveAttribute('data-tool', 'select')
  await page.keyboard.up('Space')
  await expect(page.getByRole('menuitemradio', { checked: true })).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAccessibleName('Theme · Light')
  await expect(toggle).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Space')
  await expect(toggle).toHaveAccessibleName('Theme · Dark')
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Zoom')).toBeFocused()

  await page.keyboard.press('c')
  await page.mouse.click(500, 200)
  const field = page.getByRole('textbox', { name: 'Block text' })
  await field.fill('Hello!')
  await field.press('ArrowLeft')
  await toggle.click()
  await themeOption(page, 'Light').click()
  await expect(toggle).toHaveAccessibleName('Theme · Light')
  await expect(field).toBeFocused()
  await page.keyboard.type(' world')
  await expect(field).toHaveValue('Hello world!')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.block')).toHaveText('')
})

test('native theme menu switches all tokens on an AI fixture and restores the profile choice', async ({
  tangent,
}, info) => {
  branch(tangent.boards)
  const { app, page } = await tangent.launch()
  const ai = page.locator('.block[data-author="ai"]').first()
  await ai.click()
  await expect(ai).toHaveCSS('border-color', 'rgb(255, 176, 0)')
  expect(await themeMenu(app, { select: 'Light' })).toEqual(lightTheme)
  await expect(ai).toHaveCSS('border-color', 'rgb(31, 79, 216)')
  await expect(ai).toHaveCSS('background-color', 'rgb(244, 244, 244)')
  await expect(page.locator('header')).toHaveCSS('background-color', 'rgb(246, 246, 246)')
  await expect(page.locator('.block').first()).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await page.mouse.move(1050, 710)
  await page.screenshot({ path: info.outputPath('light.png') })
  await tangent.quit()
  const next = await tangent.launch()
  await expect(next.page.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  expect(await next.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('light')
  const system = await themeMenu(next.app, { select: 'System' })
  expect(system.source).toBe('system')
  await expect(next.page.locator('body')).toHaveCSS(
    'background-color',
    system.dark ? 'rgb(11, 11, 12)' : 'rgb(255, 255, 255)',
  )
  await themeMenu(next.app, { select: 'Dark' })
  await expect(next.page.locator('body')).toHaveCSS('background-color', 'rgb(11, 11, 12)')
})

// Read after paint so a deferred update cannot pass the zero-commit assertion.
async function commits(page: Page) {
  await afterPaint(page)
  return page.evaluate(() => {
    return (window as Window & { commits?: string[] }).commits?.splice(0) ?? []
  })
}

test('300 blocks use a full map and only visible DOM, with isolated text and pan commits', async ({
  tangent,
}, info) => {
  console.log(
    execFileSync('npm', ['run', 'fixture:large', '--', tangent.boards], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .at(-1),
  )
  expect(tangent.read().blocks).toHaveLength(300)
  const { page } = await tangent.launch()
  const map = page.getByRole('img', { name: 'Board map' })
  await expect(map).toBeVisible()
  await expect(page.locator('.react-flow__minimap-node')).toHaveCount(300)
  expect(await map.boundingBox()).toEqual({ x: 1248, y: 776, width: 176, height: 108 })
  const blocks = page.locator('.block')
  await expect(blocks).toHaveCount(20)
  expect(
    await blocks.evaluateAll((elements) => {
      const canvas = document.querySelector('section')?.getBoundingClientRect()
      return (
        canvas &&
        elements.every((element) => {
          const r = element.getBoundingClientRect()
          return (
            r.right > canvas.left &&
            r.bottom > canvas.top &&
            r.left < canvas.right &&
            r.top < canvas.bottom
          )
        })
      )
    }),
  ).toBe(true)
  const first = page.locator('[data-id="b-0-0"] .block')
  await first.dblclick()
  await expect(page.getByRole('textbox')).toBeFocused()
  await page.evaluate(() => {
    const commits: string[] = []
    Object.assign(window, { commits, onBlockCommit: (id: string) => commits.push(id) })
  })
  await page.keyboard.type('abc')
  await expect(page.getByRole('textbox')).toHaveValue(/further\.abc$/)
  const typing = await commits(page)
  expect(new Set(typing)).toEqual(new Set(['b-0-0']))
  await page.keyboard.press('Escape')
  await commits(page)
  await page.mouse.move(610, 330)
  await page.mouse.wheel(12, 6)
  await expect.poll(() => first.boundingBox()).toMatchObject({ x: 260, y: 106 })
  const pan = await commits(page)
  expect(pan).toEqual([])
  console.log('Mounted', await blocks.count(), 'of 300. Typing commits', typing, 'pan commits', pan)
  // A larger pan must mount the newly exposed row exactly once and must
  // still leave every previously mounted block alone.
  await page.mouse.wheel(0, 16)
  await expect(blocks).toHaveCount(24)
  expect((await commits(page)).sort()).toEqual(['b-0-5', 'b-1-5', 'b-2-5', 'b-3-5'])
  await page.screenshot({ path: info.outputPath('large.png') })
  await map.click({ position: { x: 110, y: 55 } })
  await expect(first).toHaveCount(0)
  const view = page.locator('.react-flow__minimap-mask')
  const before = await view.getAttribute('d')
  await drag(page, 1358, 831, 18, 6)
  await expect(view).not.toHaveAttribute('d', before ?? '')
  await expect(page.getByLabel('Zoom')).toHaveText('100%')
  await page.keyboard.press('Meta+1')
  await expect(blocks).toHaveCount(300)
  await expect(page.locator('.block-label')).toHaveCount(300)
  await page.keyboard.press('Meta+0')
  await expect(page.getByLabel('Zoom')).toHaveText('100%')
  await expect(blocks).not.toHaveCount(300)
})

test('a recovered answer to an offscreen prompt is saved before the prompt mounts', async ({
  tangent,
}) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const initial = store.create()
  const prompt = { ...note, x: 2800, y: 200 }
  const runId = 'offscreen'
  const { board } = apply(
    { ...initial, blocks: [prompt] },
    {
      type: 'startRun',
      agent: 'claude',
      choice: { login: { kind: 'native' } },
      id: runId,
      blockId: prompt.id,
      startedAt: note.createdAt,
      slot: 0,
    },
  )
  store.save(board)
  store.flush()
  // Use the runner's durable handoff, as if the answer arrived on another board.
  const directory = store.directory(board.id)
  prepareOutput(directory, runId)
  deliver(directory, board.id, {
    type: 'done',
    runId,
    sessionId: 'fixture',
    text: 'Recovered answer',
    endedAt: note.createdAt,
    cwd: directory,
    profile: '',
    choice: { login: { kind: 'native' } },
  })
  const { page } = await tangent.launch()
  await expect.poll(() => tangent.read().runs[0]?.status).toBe('done')
  await expect(page.locator('.block')).toHaveCount(0)
  const saved = tangent.read()
  expect(saved.view).toEqual(initial.view)
  expect(saved.blocks[1]).toMatchObject({ x: prompt.x, y: prompt.y + 92, unread: true })
  await page.keyboard.press('Meta+1')
  await expect(page.getByText('Recovered answer')).toBeVisible()
  await expect(page.locator('.react-flow__edge-path')).toHaveCount(1)
})

function saveCompactPrompt(root: string) {
  const store = new BoardStore(root, (error) => {
    throw error
  })
  store.save(
    apply(store.create(), {
      type: 'batch',
      commands: [
        { type: 'insert', block: tallPrompt },
        { type: 'view', view: { x: 400, y: 250, zoom: 0.5 } },
      ],
    }).board,
  )
  store.flush()
}

test('Tab after reopening at 50% leaves room for the full parent at 100%', async ({ tangent }) => {
  saveCompactPrompt(tangent.boards)
  const { page } = await tangent.launch()
  const parent = page.locator(`[data-id="${tallPrompt.id}"] .block`)
  await expect(parent).toHaveAttribute('data-compact', 'true')
  await parent.click()
  await page.keyboard.press('Tab')
  const editor = page.getByRole('textbox', { name: 'Block text' })
  await expect(editor).toBeFocused()
  await expect(parent).toHaveAttribute('data-compact', 'true')
  await editor.fill('Child')
  await page.keyboard.press('Escape')
  const child = page.locator('.block[data-selected="true"]')
  await expect(child).toHaveText('Child')
  await expect(page.locator('.react-flow__edge')).toHaveCount(1)
  await expect(page.getByLabel('Zoom')).toHaveText('50%')
  await page.keyboard.press('Meta+0')
  await expect(page.getByLabel('Zoom')).toHaveText('100%')
  await expect(parent).toHaveCSS('height', '226px')
  await expect.poll(async () => {
    const top = await parent.boundingBox()
    const next = await child.boundingBox()
    return top && next && { dx: next.x - top.x, gap: next.y - top.y - top.height }
  }).toEqual({ dx: 0, gap: 46 })
})

test('Tab at 50% still clears a selected parent after panning it offscreen', async ({ tangent }) => {
  saveCompactPrompt(tangent.boards)
  const { page } = await tangent.launch()
  await page.getByText('Line 1', { exact: true }).click()
  await page.mouse.move(610, 330)
  await page.mouse.wheel(0, 700)
  await expect(page.locator('.block')).toHaveCount(0)
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: 'Block text' })).toBeFocused()
  await expect.poll(() => tangent.read().blocks[1]).toMatchObject({ x: 280, y: 372 })
})

test('Tab at 50% leaves the first column for a pending answer under the full parent', async ({
  tangent,
}) => {
  saveCompactPrompt(tangent.boards)
  const { page } = await tangent.launch()
  const label = page.getByText('Line 1', { exact: true })
  await label.click()
  await page.keyboard.press('Meta+Enter')
  const card = page.locator('.run-card')
  await expect(card).toHaveCSS('top', '372px')
  await label.click()
  await page.keyboard.press('Tab')
  await page.getByRole('textbox', { name: 'Block text' }).fill('Child')
  await page.keyboard.press('Escape')
  await expect(card).toBeVisible()
  await expect.poll(() => tangent.read().blocks.find((b) => b.text === 'Child')).toMatchObject({
    x: 576,
    y: 372,
  })
  await expect.poll(() => tangent.read().blocks.find((b) => b.author === 'ai')).toMatchObject({
    x: 280,
    y: 372,
  })
  expect(tangent.read().view).toEqual({ x: 400, y: 250, zoom: 0.5 })
})

test('running a compact title reserves space for the full prompt at normal zoom', async ({
  tangent,
}) => {
  saveCompactPrompt(tangent.boards)
  const { page } = await tangent.launch()
  await page.getByText('Line 1', { exact: true }).click()
  await page.keyboard.press('Meta+Enter')
  const card = page.locator('.run-card')
  await expect(card).toBeVisible()
  expect(tangent.read().runs[0]?.promptHeight).toBe(226)
  await expect(card).toHaveCSS('top', '372px')
  // The arrow still starts at the visible label.
  await expect(page.locator('.run-arrow path')).toHaveAttribute('d', /^M412,148\b/)
  await expect.poll(() => tangent.read().blocks[1]?.y).toBe(372)
  await page.keyboard.press('Meta+0')
  await expect(page.locator('[data-author="user"]')).toHaveCSS('height', '226px')
})

test('Run again keeps a visible card in place when its prompt is above the viewport', async ({
  tangent,
}) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const prompt = { ...tallPrompt, y: -252 }
  store.save(
    apply(store.create(), {
      type: 'batch',
      commands: [
        { type: 'insert', block: prompt },
        {
          type: 'startRun',
          id: 'stale',
          blockId: prompt.id,
          slot: 0,
          agent: 'claude',
          choice: { login: { kind: 'native' } },
          startedAt: note.createdAt,
          promptHeight: 226,
        },
      ],
    }).board,
  )
  store.flush()
  const { page } = await tangent.launch()
  const card = page.locator('.run-card')
  await expect(card).toHaveCSS('top', '20px')
  await expect(page.locator('.block')).toHaveCount(0)
  await card.getByRole('button', { name: 'Run again' }).click()
  await expect(card.getByRole('button', { name: 'Stop Claude' })).toBeVisible()
  expect(tangent.read().runs[1]?.promptHeight).toBe(226)
  await expect(card).toHaveCSS('top', '20px')
  await expect.poll(() => tangent.read().blocks[1]?.y).toBe(20)
})

test('offscreen recovery keeps both answer shapes and a retry card below a moved tall prompt', async ({
  tangent,
}) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const prompt = tallPrompt
  let board = apply(store.create(), { type: 'insert', block: prompt }).board
  const directory = store.directory(board.id)
  for (const [slot, id] of ['plain', 'linked', 'interrupted'].entries()) {
    board = apply(board, {
      type: 'startRun',
      id,
      blockId: prompt.id,
      slot,
      agent: 'claude',
      choice: { login: { kind: 'native' } },
      startedAt: note.createdAt,
      promptHeight: 226,
    }).board
    prepareOutput(directory, id)
  }
  board = apply(board, { type: 'move', id: prompt.id, x: 2800, y: 200 }).board
  store.save(board)
  store.flush()
  // The third run has no receipt. Its interrupted card must use the same row.
  for (const runId of ['plain', 'linked']) {
    deliver(directory, board.id, {
      type: 'done',
      runId,
      sessionId: runId,
      text: 'Answer',
      endedAt: note.createdAt,
      cwd: directory,
      profile: '',
      choice: { login: { kind: 'native' } },
      blocks:
        runId === 'plain'
          ? undefined
          : [
              { text: 'Head', files: [] },
              { text: 'Part', parent: 0, files: [] },
            ],
    })
  }
  const { page } = await tangent.launch()
  await expect
    .poll(() => tangent.read().runs.map((run) => run.status))
    .toEqual(['done', 'done', 'failed'])
  await expect(page.locator('.block')).toHaveCount(0)
  const saved = tangent.read()
  expect(saved.blocks.find((b) => b.text === 'Answer')).toMatchObject({ x: 2800, y: 472 })
  expect(saved.blocks.find((b) => b.text === 'Head')).toMatchObject({ x: 3096, y: 472 })
  expect(saved.blocks.find((b) => b.text === 'Part')?.y).toBeGreaterThan(472)
  await expect(page.locator('.run-card')).toHaveCSS('top', '472px')
  await page.keyboard.press('Meta+1')
  const bounds = await page.locator('[data-author="user"]').boundingBox()
  if (!bounds) throw new Error('Missing prompt')
  for (const text of ['Answer', 'Head']) {
    const box = await page.getByText(text, { exact: true }).boundingBox()
    expect(box?.y).toBeGreaterThan(bounds.y + bounds.height)
  }
})

test('a collapsed path can reveal an attachment, and a grouped image keeps its resized width', async ({
  tangent,
}) => {
  branch(tangent.boards, 0.5)
  const { page } = await tangent.launch()
  const answer = page.locator('[data-id="a"] .block')
  await answer.drop({
    files: {
      name: 'origin.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Earlier research'),
    },
  })
  await expect.poll(() => tangent.read().blocks[1]?.files.length).toBe(1)
  await expect(answer.locator('.attachments')).toHaveCount(0)
  await answer.click()
  await page.getByText('Is a virus alive?').click({ modifiers: ['Shift'] })
  await page.keyboard.press('Meta+g')
  await expect(page.locator('.group-card')).toHaveCount(1)
  await page.getByText('Not on its own').click()
  await page.keyboard.press('p')
  await page.locator('.path-files').click()
  await expect(page.locator('.group-card')).toHaveCount(0)
  await expect(answer).toHaveAttribute('data-selected', 'true')
  await page.keyboard.press('Meta+y')
  await expect(
    page.getByRole('dialog').getByRole('heading', { name: 'Earlier research' }),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('p')

  await page.locator('section').drop({
    files: {
      name: 'study.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><circle cx="60" cy="45" r="30"/></svg>',
      ),
    },
  })
  const image = page.locator('.block[data-image="true"]')
  await expect(image.locator('img')).toHaveJSProperty('naturalWidth', 120)
  const grip = await image.getByRole('button', { name: 'Resize image' }).boundingBox()
  if (!grip) throw new Error('Missing resize handle')
  await drag(page, grip.x + 3, grip.y + 3, 40, 30)
  await expect(image).toHaveCSS('width', '344px')
  await page.getByText('Order that feeds on energy').click({ modifiers: ['Shift'] })
  await page.keyboard.press('Meta+g')
  await expect(image).toHaveCount(0)
  await page.keyboard.press('Meta+Shift+g')
  await expect(image).toHaveCSS('width', '344px')
  await expect(image.locator('img')).toHaveJSProperty('naturalWidth', 120)
})
