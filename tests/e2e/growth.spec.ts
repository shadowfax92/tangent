/** Exercise automatic placement through durable answers, without the toolbar or real agents. */
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { apply, type AnswerBlock, type Command } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'
import { deliver, prepareOutput } from '../../src/runner/results'
import { note } from '../fixtures'
import { drag, test } from './app'

const choice = { login: { kind: 'native' } } as const

function part(title: string, text: string, parent?: number): AnswerBlock {
  return { title, text, parent, files: [] }
}

async function separatedCards(page: Page) {
  const rects = await page.locator('.react-flow__node, .run-card').evaluateAll((nodes) =>
    nodes.map((node) => {
      const { left, right, top, bottom } = node.getBoundingClientRect()
      return { left, right, top, bottom, id: node.dataset.id ?? 'run-card' }
    }),
  )
  for (const [index, a] of rects.entries())
    for (const b of rects.slice(index + 1))
      expect(
        a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom,
        `${a.id} overlaps ${b.id}`,
      ).toBe(true)
  return rects
}

test('two ten-card answers spread across the board at reading zoom without Auto arrange', async ({
  tangent,
}, info) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const prompts = [
    { ...note, x: 850, y: 50, text: 'Where does a bus lose time on a typical city route?' },
    {
      ...note,
      id: 'pilot',
      x: 2650,
      y: 50,
      text: 'How could we test a better timetable in ten steps?',
    },
  ]
  let board = apply(store.create(), {
    type: 'batch',
    commands: [
      { type: 'view', view: { x: 0, y: 0, zoom: 0.63 } },
      ...prompts.map((block) => ({ type: 'insert' as const, block })),
    ],
  }).board
  const map = await store.importFile(board.id, {
    name: 'stops.svg',
    mediaType: 'image/svg+xml',
    bytes:
      new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="160">
      <rect width="400" height="160" fill="#eef3fe"/>
      <path d="M15 110H120L196 48H380" fill="none" stroke="#1f4fd8" stroke-width="8"/>
      <g stroke="#152b65" stroke-width="4" fill="white">
        <circle cx="45" cy="110" r="9"/><circle cx="120" cy="110" r="9"/>
        <circle cx="196" cy="48" r="9"/><circle cx="276" cy="48" r="9"/><circle cx="355" cy="48" r="9"/>
      </g>
      <g font-family="sans-serif" font-size="18" fill="#152b65">
        <text x="20" y="85">Park</text><text x="80" y="146">Market</text>
        <text x="172" y="25">Main</text><text x="237" y="88">Central</text><text x="337" y="25">Pier</text>
      </g>
    </svg>`),
  })
  if (!map) throw new Error('Missing route map')
  const branches = [
    part(
      'Three places to look',
      'Split the trip into the time spent moving, waiting for a light and standing at a stop. Each delay calls for a different fix. Start with a few trips in each direction.\n\nCompare a crowded morning trip against a quiet midday one. What changes, and what stays the same? Record delays in seconds so that the busiest stops are easy to compare.',
    ),
    part(
      '1. Time at the curb',
      'A stop can take ten seconds or two minutes. Look for the difference between a queue of riders and a queue of buses.\n\nStop | Seconds\n--- | ---:\nMarket | 75\nCentral | 48\nPier | 22',
      0,
    ),
    part(
      'Ticket checks',
      'When everyone boards at the front, paying and validating fares happens in a single line. Try all-door boarding on the busiest segment.\n\nCheck how long riders wait to step aboard at Market before changing any other stops.',
      1,
    ),
    part(
      'Space on the platform',
      'Does the driver have room to pull up to the curb? A blocked stop means an extra maneuver for the driver and a longer step for riders.',
      1,
    ),
    part(
      '2. Waiting for a signal',
      'Count how often a bus has to stop twice at the same light. A long cycle can cost more time than a busy platform.\n\nTrack the bus from the back of the queue to the far side of the crossing. A small delay at the stop may cost a whole cycle at the next light.',
      0,
    ),
    part(
      'Early green',
      'Ask the controller to end the crossing phase a few seconds sooner for late buses. Check that people walking still have enough time.',
      4,
    ),
    part(
      'Stop location',
      'A stop just past the junction lets the driver clear the light before opening the doors. Compare matched stops on the same street.',
      4,
    ),
    part(
      '3. Traffic between stops',
      'Use location traces to find the slowest stretches. Separate predictable bottlenecks from occasional disruptions before changing a route.\n\n- Mark the bottleneck on a map.\n- Count the vehicles ahead of the bus.\n- Check again after the rush.',
      0,
    ),
    part(
      'Morning deliveries',
      'A loading bay can relieve a pinch point. Record the time of day and the number of vehicles that have to change lanes.',
      7,
    ),
    part(
      'A short bus lane',
      'Give buses a way past the last few cars at a busy junction. Measure the queue before and after the change.',
      7,
    ),
  ]
  const steps = [
    [
      'Pick one corridor',
      'Start on a route that runs every few minutes. Choose one direction and a two-hour window for the pilot.\n\nThis example runs east from Park to the Pier, with a transfer at Central. Check which stops handle the heaviest morning crowds.',
    ],
    [
      'Ride the route',
      'Meet drivers at the terminal. Ask where they wait for the clock and where they struggle to catch up.\n\nAsk one driver to mark a reliable timepoint, then check the last five trips against that mark.',
    ],
    [
      'Record the baseline',
      'Collect two weeks of departures and arrivals. Flag holidays, road closures and large events so they can be compared separately.\n\nDay | Departures\n--- | ---:\nMonday | 42\nFriday | 45',
    ],
    [
      'Choose a control',
      'Find a similar route with no timetable changes planned. Use it to account for weather and citywide traffic.\n\nMake sure neither route has construction planned during the trial. A closed lane could mask the effect.',
    ],
    [
      'Plot the spread',
      'For each stop, show the median trip and the slowest ten percent. Averages alone can hide a long tail of missed connections.\n\nStart with the transfer at Central. How often does the slowest trip miss the train?',
    ],
    [
      'Move the slack',
      'Shift a minute of recovery time from a quiet stretch to a busy transfer point. Keep the total cycle time fixed.\n\nStop | Change\n--- | ---:\nPark | −1 min\nCentral | +1 min',
    ],
    [
      'Check connections',
      'Trace a few common transfers by hand. How many riders would miss the next train if their bus arrived a minute later?\n\nConsider both directions. In the evening the key transfer might be from the ferry to the bus.',
    ],
    [
      'Publish a trial',
      'Share the revised times at stops and in trip planners. Give drivers a clear start date and an easy way to report issues.\n\nReview the timetable with the drivers before sharing it at stops.',
    ],
    [
      'Watch for bunching',
      'Track the gap between buses as well as punctuality. Two buses arriving together can both be on time.\n\n- Check long gaps first.\n- Compare the number of paired buses.\n- Note skipped stops.',
    ],
    [
      'Review the results',
      'Compare wait times, transfers and driver feedback with the baseline. Decide which changes to keep before extending the trial.\n\nWrite down the change in minutes saved per rider. Include any stops where journeys became slower.',
    ],
  ].map(([title, text], index) =>
    part(`${index + 1}. ${title}`, text ?? '', index ? index - 1 : undefined),
  )
  branches[0]?.files.push(map)
  steps[0]?.files.push(map)
  const directory = store.directory(board.id)
  for (const [id, blockId, blocks] of [
    ['branches', note.id, branches],
    ['steps', 'pilot', steps],
  ] as const) {
    board = apply(board, {
      type: 'startRun',
      id,
      blockId,
      slot: 0,
      agent: 'claude',
      choice,
      startedAt: note.createdAt,
    }).board
    prepareOutput(directory, id)
    deliver(directory, board.id, {
      type: 'done',
      runId: id,
      sessionId: id,
      blocks,
      text: 'Route notes',
      endedAt: note.createdAt,
      cwd: directory,
      profile: '',
      choice,
    })
  }
  store.save(board)
  store.flush()
  const { app, page } = await tangent.launch()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(2560, 1410))
  await expect.poll(() => tangent.read().blocks.length).toBe(22)
  const saved = tangent.read()
  await expect(page.locator('.react-flow__minimap-node')).toHaveCount(22)
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('.react-flow__node img').first()).toHaveJSProperty('naturalWidth', 400)
  await page.screenshot({ path: info.outputPath('growth.png') })
  console.log('Cards visible at 63%', await page.locator('.react-flow__node').count())
  for (const run of saved.runs) {
    const cards = saved.blocks.filter((b) => b.runId === run.id)
    console.log(
      run.id,
      'x span',
      Math.max(...cards.map((b) => b.x)) - Math.min(...cards.map((b) => b.x)),
      'y span',
      Math.max(...cards.map((b) => b.y)) - Math.min(...cards.map((b) => b.y)),
    )
  }
  expect(saved.blocks.slice(0, 2)).toEqual(board.blocks)
  expect(saved.view).toEqual(board.view)
  expect(saved.arrows).toHaveLength(20)
  for (const run of saved.runs) {
    const cards = saved.blocks.filter((b) => b.runId === run.id)
    expect(cards).toHaveLength(10)
    expect(Math.max(...cards.map((b) => b.x)) - Math.min(...cards.map((b) => b.x))).toBeGreaterThan(
      600,
    )
  }
  const siblings = saved.blocks.filter((b) => b.runId === 'branches' && /^\d/.test(b.title ?? ''))
  const columns = siblings.map((b) => b.x)
  expect(columns).toHaveLength(3)
  expect(columns).toEqual(columns.toSorted((a, b) => a - b))
  await expect(page.locator('.react-flow__node')).toHaveCount(22)
  const canvas = await page.locator('.react-flow').boundingBox()
  if (!canvas) throw new Error('Missing canvas')
  for (const card of await separatedCards(page)) {
    expect(card.left).toBeGreaterThan(canvas.x)
    expect(card.top).toBeGreaterThan(canvas.y)
    expect(card.right).toBeLessThan(canvas.x + canvas.width)
    expect(card.bottom).toBeLessThan(canvas.y + canvas.height)
  }
})

test('parallel trees and a repeat run leave the earlier answers and a dragged note clear', async ({
  tangent,
}, info) => {
  const { app, page } = await tangent.launch()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(2560, 1410))
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  const field = page.getByRole('textbox', { name: 'Block text' })
  await page.mouse.dblclick(770, 500)
  await field.fill('Keep this here')
  await field.press('Escape')
  await drag(page, 820, 522, -100, -10)
  await page.mouse.dblclick(930, 100)
  await field.fill('Compare two routes.')
  await field.press('Escape')
  const prompt = page.getByText('Compare two routes.', { exact: true })
  await prompt.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Run all agents' }).click()
  await expect(page.locator('.run-card')).toHaveCount(3)
  const { id, runs, blocks } = tangent.read()
  for (const run of runs) {
    const out = join(tangent.boards, id, 'runs', run.id, 'out')
    await expect.poll(() => existsSync(out)).toBe(true)
    writeFileSync(
      join(out, 'answer.json'),
      JSON.stringify({
        blocks: [
          { id: 'head', text: `# Routes\n${'Two alternatives.\n'.repeat(14)}` },
          { id: 'first', parent: 'head', text: 'Use the bridge.' },
          { id: 'second', parent: 'head', text: 'Take the ferry.' },
        ],
      }),
    )
  }
  await expect.poll(() => tangent.read().blocks.length).toBe(11)
  const parallel = tangent.read()
  expect(parallel.blocks.slice(0, 2)).toEqual(blocks)
  await prompt.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Run Claude' }).click()
  await expect.poll(() => tangent.read().blocks.length).toBe(12)
  const repeated = tangent.read()
  expect(repeated.blocks.slice(0, 11)).toEqual(parallel.blocks)
  expect(repeated.arrows).toHaveLength(10)
  await page.keyboard.press('Meta+1')
  const nodes = page.locator('.react-flow__node')
  await expect(nodes).toHaveCount(12)
  await expect(page.locator('.react-flow__node .more')).toHaveCount(3)
  for (let i = 0; i < 3; i++) await page.locator('.react-flow__node .more').first().click()
  await page.emulateMedia({ colorScheme: 'light' })
  await page.mouse.move(0, 0)
  await page.screenshot({ path: info.outputPath('parallel.png') })
  await separatedCards(page)
})

test('Tab fans out on both sides and leaves room for More without moving the parent', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await page.mouse.dblclick(700, 75)
  const editor = page.getByRole('textbox', { name: 'Block text' })
  await editor.fill(`# Options\n${'Consider a route.\n'.repeat(19)}`)
  await editor.press('Escape')
  const parent = page.locator('.react-flow__node').first()
  const start = await parent.boundingBox()
  for (const route of ['Bus', 'Bicycle', 'Rail']) {
    await parent.locator('h1').click()
    await page.keyboard.press('Tab')
    await editor.fill(route)
    await editor.press('Escape')
  }
  await parent.locator('.more').click()
  const expanded = await parent.boundingBox()
  if (!start || !expanded) throw new Error('Missing parent')
  expect(expanded).toMatchObject({ x: start.x, y: start.y })
  const children = await page.locator('.react-flow__node').evaluateAll((nodes) =>
    nodes.slice(1).map((node) => {
      const { x, y } = node.getBoundingClientRect()
      return { x, y }
    }),
  )
  expect(children).toHaveLength(3)
  for (const child of children) expect(child.y).toBeGreaterThan(expanded.y + expanded.height)
  expect(children.map(({ x }) => Math.sign(x - start.x))).toEqual([0, 1, -1])
  await page.keyboard.press('Meta+z')
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.react-flow__node')).toHaveCount(3)
})

test('a widening hidden answer leaves its compact neighbor clear', async ({ tangent }) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const blocks = [
    { ...note, id: 'first', x: 100, y: 50, text: 'Bus route' },
    { ...note, x: 100, y: 210 },
    { ...note, id: 'peer', x: 396, y: 50, text: 'Keep this note clear' },
  ]
  const { board } = apply(store.create(), {
    type: 'batch',
    commands: [
      { type: 'view', view: { x: 0, y: 0, zoom: 0.5 } },
      ...blocks.map((block) => ({ type: 'insert' as const, block })),
      {
        type: 'startRun',
        id: 'compare',
        blockId: note.id,
        slot: 0,
        agent: 'claude',
        choice,
        startedAt: note.createdAt,
      },
      { type: 'group', id: 'topic', blockIds: ['first', note.id] },
    ],
  })
  store.save(board)
  store.flush()
  const directory = store.directory(board.id)
  prepareOutput(directory, 'compare')
  deliver(directory, board.id, {
    type: 'done',
    runId: 'compare',
    sessionId: 'compare',
    text: 'Two options',
    blocks: [
      part('Route', 'Two options'),
      part('Bridge', 'Uptown', 0),
      part('Ferry', 'Downtown', 0),
    ],
    endedAt: note.createdAt,
    cwd: directory,
    profile: '',
    choice,
  })
  const { page } = await tangent.launch()
  await expect.poll(() => tangent.read().blocks.length).toBe(6)
  const card = page.locator('.group-card')
  await expect(card.getByLabel('Unread')).toBeVisible()
  const bounds = await card.boundingBox()
  const peer = await page.locator('[data-id="peer"]').boundingBox()
  if (!bounds || !peer) throw new Error('Missing group neighbor')
  expect(bounds.x + bounds.width).toBeLessThan(peer.x)
  await card.dblclick()
  await expect(page.locator('.react-flow__node')).toHaveCount(6)
  await tangent.quit()
  expect(tangent.read().blocks.slice(0, 3)).toEqual(blocks)
})

// Center and right are taken. The next candidate is under a group that has
// may never have been expanded in this window. Its full contents must clear Third.
for (const { name, y, text, error, topicY, running } of [
  { name: 'the lower rows of a collapsed group', y: 332, text: 'Stop' },
  { name: 'a tall hidden member', y: 210, text: 'Stop '.repeat(100) },
  { name: 'a hidden failed run', y: 240, text: 'Stop', error: 'Offline' },
  { name: 'a running agent inside a group', y: 240, text: 'Stop', running: true },
  {
    name: 'the bottom of a multi-line hidden failure',
    y: 240,
    text: 'Stop',
    error: 'Offline. '.repeat(48),
    topicY: 450,
  },
]) {
  test(`Tab clears ${name}`, async ({ tangent }) => {
    const store = new BoardStore(tangent.boards, (error) => {
      throw error
    })
    const row = topicY ?? 240
    const blocks = [
      { ...note, id: 'first', x: 120, y: 40, text: 'Route' },
      { ...note, id: 'hidden', x: 120, y, text },
      { ...note, x: 416, y: row, text: 'Topic' },
      { ...note, id: 'center', x: 416, y: row + 92, text: 'First' },
      { ...note, id: 'right', x: 712, y: row + 92, text: 'Second' },
    ]
    const commands: Command[] = blocks.map((block) => ({ type: 'insert', block }))
    if (error)
      commands.push(
        {
          type: 'startRun',
          id: 'compare',
          blockId: 'hidden',
          slot: 0,
          agent: 'claude',
          choice,
          startedAt: note.createdAt,
        },
        {
          type: 'finishRun',
          result: {
            type: 'failed',
            runId: 'compare',
            error,
            endedAt: note.createdAt,
            cwd: tangent.boards,
            profile: '',
            choice,
          },
        },
      )
    if (!running) commands.push({ type: 'group', id: 'topic', blockIds: ['first', 'hidden'] })
    store.save(apply(store.create(), { type: 'batch', commands }).board)
    store.flush()
    const { page } = await tangent.launch()
    if (running) {
      // Recovery turns an abandoned run into an interruption. Start a real
      // scripted turn in this window before hiding the prompt instead.
      const prompt = page.locator('[data-id="hidden"]')
      await prompt.click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Run agy' }).click()
      await expect(page.locator('.run-card')).toBeVisible()
      await prompt.click()
      await page.locator('[data-id="first"]').click({ modifiers: ['Shift'] })
      await page.keyboard.press('Meta+g')
      await expect(page.locator('.group-card')).toBeVisible()
      await expect(page.locator('.run-card')).toHaveCount(0)
    }
    await page.getByText('Topic', { exact: true }).click()
    await page.keyboard.press('Tab')
    await page.getByRole('textbox', { name: 'Block text' }).fill('Third')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Expand group' }).click()
    await expect(page.locator('.react-flow__node')).toHaveCount(6)
    if (error) await expect(page.locator('.run-card')).toBeVisible()
    if (running) await expect(page.locator('.run-card .stop')).toBeVisible()
    await separatedCards(page)
    await tangent.quit()
    const saved = tangent.read()
    expect(saved.blocks.slice(0, 5)).toEqual(blocks)
    const child = saved.blocks.at(-1)
    expect(child?.text).toBe('Third')
    for (const block of blocks.slice(1))
      expect(Math.abs((child?.x ?? 0) - block.x)).toBeGreaterThanOrEqual(296)
  })
}

test('successive single answers turn into a new column without changing the earlier path', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  const editor = page.getByRole('textbox', { name: 'Block text' })
  await page.mouse.dblclick(510, 100)
  for (const [index, text] of ['Where?', 'When?', 'How?'].entries()) {
    if (index) {
      await page.locator('.react-flow__node [data-author="ai"]').last().click()
      await page.keyboard.press('Tab')
    }
    await editor.fill(text)
    await editor.press('Meta+Enter')
    await expect.poll(() => tangent.read().blocks.length).toBe(2 * (index + 1))
  }
  await tangent.quit()
  const board = tangent.read()
  expect(board.runs[2]?.inputs.map((b) => b.blockId)).toEqual(
    board.blocks.slice(0, 5).map((b) => b.id),
  )
  const [first, , , turn, next, tail] = board.blocks
  if (!first || !turn || !next || !tail) throw new Error('Missing turn')
  expect(turn.x).toBe(first.x)
  expect(next.x).toBeGreaterThanOrEqual(first.x + 296)
  expect(tail.x).toBe(next.x)
  expect(tail.y).toBeGreaterThan(next.y)
})

test('saved indentations and elbows survive reopen and undoing Auto arrange', async ({
  tangent,
}) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const { board } = apply(store.create(), {
    type: 'batch',
    commands: [
      { type: 'insert', block: { ...note, x: 200, y: 40 } },
      {
        type: 'startRun',
        id: 'legacy',
        blockId: note.id,
        slot: 0,
        agent: 'claude',
        choice,
        startedAt: note.createdAt,
      },
      {
        type: 'finishRun',
        result: {
          type: 'done',
          runId: 'legacy',
          sessionId: 'legacy',
          text: 'Two routes',
          blocks: [
            part('Route', 'Two options'),
            part('Bridge', 'Uptown', 0),
            part('Ferry', 'Downtown', 0),
          ],
          endedAt: note.createdAt,
          cwd: tangent.boards,
          profile: '',
          choice,
        },
        position: [
          { x: 200, y: 160, width: 264 },
          { x: 228, y: 330, width: 236 },
          { x: 228, y: 470, width: 236 },
        ],
      },
    ],
  })
  store.save(board)
  store.flush()
  const { page } = await tangent.launch()
  const elbows = page.locator('.react-flow__edge-answer .react-flow__edge-path')
  await expect(elbows).toHaveCount(2)
  await expect(elbows.first()).toHaveAttribute('d', / V.* H/)
  await expect(page.locator('[data-id="answer-legacy.1"] .block')).toHaveCSS('width', '236px')
  await page.getByRole('button', { name: /Auto arrange/ }).click()
  await expect.poll(() => tangent.read().blocks).not.toEqual(board.blocks)
  await page.keyboard.press('Meta+z')
  await expect(elbows).toHaveCount(2)
  await tangent.quit()
  expect(tangent.read()).toMatchObject({
    blocks: board.blocks,
    arrows: board.arrows,
    view: board.view,
  })
})
