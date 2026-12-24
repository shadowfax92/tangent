/** Run the document, slot allocation and runner together without Electron.
 * These sessions deliberately finish out of order or send output after Stop. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { type Agent, agentIds } from '../../src/agents'
import { apply, type Board, type RunEvent } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'
import { placeAnswer, previewAnswer } from '../../src/canvas/answerLayout'
import { runSlots, slotPosition } from '../../src/canvas/placement'
import { Runner } from '../../src/runner'
import { scripted } from '../../src/runner/scripted'
import { note } from '../fixtures'

const size = { width: 264, height: 46, rowGap: 46, columnGap: 32, cardHeight: 112, minWidth: 96 }
const parent = { id: note.id, position: note }
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'tangent-concurrent-'))
  roots.push(root)
  return new BoardStore(root, (error) => {
    throw error
  })
}

function reserve(board: Board, agents: Agent[], profile = '') {
  const nodes = board.blocks.map((block) => ({ id: block.id, position: block }))
  const slots = runSlots(parent, nodes, board, agents, size)
  return apply(board, {
    type: 'batch',
    commands: slots.map(({ agent, slot }) => ({
      type: 'startRun',
      agent,
      choice: { login: profile ? { kind: 'ark-named', name: profile } : { kind: 'native' } },
      slot,
      id: crypto.randomUUID(),
      blockId: note.id,
      startedAt: note.createdAt,
    })),
  }).board
}

test('reverse completion keeps pick order and rerunning adds a new sibling', async () => {
  const store = workspace()
  const order: Agent[] = ['agy', 'claude', 'codex']
  let board = reserve({ ...store.create(), blocks: [note] }, order)
  const transport = scripted(({ agent }) => [
    { delay: (2 - order.indexOf(agent)) * 15 },
    { text: agent },
  ])
  const runner = new Runner(transport, '', (_, result) => {
    if (result.type !== 'done') return
    const run = board.runs.find((run) => run.id === result.runId)
    if (!run) throw new Error('Unknown run')
    const position = slotPosition(parent, run.slot, size)
    board = apply(board, { type: 'finishRun', result, position }).board
  })
  async function launch() {
    store.save(board)
    const snapshot = store.snapshot(board.id)
    await Promise.all(
      board.runs
        .filter((run) => run.status === 'running')
        .map((run) => runner.start({ ...snapshot, runId: run.id })),
    )
  }
  await launch()
  expect(board.blocks.slice(1).map((block) => [block.text, block.x])).toEqual([
    ['codex', note.x + 592],
    ['claude', note.x + 296],
    ['agy', note.x],
  ])
  const before = board.blocks
  board = reserve(board, ['codex'], 'alternate')
  await launch()
  expect(board.blocks.slice(0, 4)).toEqual(before)
  expect(board.blocks[4]).toMatchObject({ text: 'codex', x: note.x + 888 })
  expect(board.runs[3]).toMatchObject({ profile: 'alternate', slot: 3, status: 'done' })
  expect(new Set(board.runs.map((run) => run.sessionId))).toHaveLength(4)
  expect(board.arrows.map((arrow) => arrow.from)).toEqual(Array(4).fill(note.id))
})

test('Stop all revokes every board and drops even hostile late output', async () => {
  const store = workspace()
  const transport = scripted([{ activity: 'working' }, { delay: 500 }], [{ text: 'late' }])
  const results: RunEvent[] = []
  const runner = new Runner(transport, '', (_, event) => {
    if (event.type === 'status') {
      if (event.activity === 'working' && ++started === 6) runner.cancelAll()
    } else results.push(event)
  })
  let started = 0
  const tasks = []
  const snapshots = []
  for (let i = 0; i < 2; i++) {
    const board = reserve({ ...store.create(), blocks: [note] }, agentIds)
    store.save(board)
    const snapshot = store.snapshot(board.id)
    snapshots.push(snapshot)
    for (const run of board.runs) tasks.push(runner.start({ ...snapshot, runId: run.id }))
  }
  expect(runner.runningDirectories()).toHaveLength(6)
  await Promise.all(tasks)
  expect(runner.runningDirectories()).toEqual([])
  expect(results.map((event) => event.type)).toEqual(Array(6).fill('cancelled'))
  for (const { board, directory } of snapshots)
    expect(runner.recover(directory, board).map((event) => event.type)).toEqual(
      Array(3).fill('cancelled'),
    )
})

test.each(['limited', 'missing'])(
  'a %s profile fails by name before opening a session',
  async (profile) => {
    const store = workspace()
    const board = reserve({ ...store.create(), blocks: [note] }, ['codex'], profile)
    store.save(board)
    const snapshot = store.snapshot(board.id)
    const transport = scripted()
    const open = vi.spyOn(transport, 'open')
    const runner = new Runner(transport, '', () => {})
    for (const run of board.runs) await runner.start({ ...snapshot, runId: run.id })
    expect(open).not.toHaveBeenCalled()
    expect(runner.recover(snapshot.directory, board)).toMatchObject([
      {
        type: 'failed',
        profile,
        error: expect.stringMatching(new RegExp(`Codex profile ${profile} .*${profile}`)),
      },
    ])
  },
)

test('hidden children and outstanding runs keep their columns across gaps', () => {
  const store = workspace()
  const child = { ...note, id: 'hidden', x: note.x + 296, y: note.y + 200 }
  const board = reserve(
    {
      ...store.create(),
      blocks: [note, child],
      arrows: [{ id: 'arrow', from: note.id, to: child.id }],
    },
    ['codex'],
  )
  const slots = runSlots(parent, [parent], board, ['agy', 'claude'], size)
  expect(slots).toEqual([
    { agent: 'agy', slot: 3 },
    { agent: 'claude', slot: 4 },
  ])
})

test.each([
  [2, 1, 0],
  [0, 1, 2],
  [1, 2, 0],
])(
  'linked answers keep their reserved heads and clear earlier branches when slot %i finishes first',
  (...order) => {
    const seeded = apply(workspace().create(), { type: 'insert', block: note }).board
    let board = reserve(seeded, agentIds)
    const dimensions = new Map([[note.id, { width: 264, height: 88, detail: 46 }]])
    for (const index of order) {
      const run = board.runs[index]
      if (!run) throw new Error('Missing reservation')
      const result = {
        type: 'done' as const,
        runId: run.id,
        sessionId: run.id,
        text: 'Comparison',
        cwd: '',
        endedAt: note.createdAt,
        profile: run.profile,
        choice: run.choice,
        blocks: [
          { text: 'Two routes', files: [] },
          { parent: 0, text: 'Route A', files: [] },
          { parent: 0, text: 'Route B', files: [] },
        ],
      }
      const answer = previewAnswer(board, result)
      for (const card of answer.cards)
        dimensions.set(card.id, { width: 264, height: 230, detail: 230 })
      const position = placeAnswer(answer, { dimensions, runHeights: new Map(), spacing: size })
      expect(position[0]).toEqual(slotPosition(parent, index, size))
      board = apply(board, { type: 'finishRun', result, position }).board
    }
    const answers = board.blocks.slice(1)
    expect(answers).toHaveLength(9)
    for (const a of answers)
      for (const b of answers)
        if (a !== b) expect(Math.abs(a.x - b.x) >= 296 || Math.abs(a.y - b.y) >= 276).toBe(true)
  },
)

test.each([
  { launch: 46, cached: undefined },
  { launch: 490, cached: 46 },
])(
  'a pending card reserves launch, cached and expanded rows ($launch, $cached)',
  ({ launch, cached }) => {
    const other = { ...note, id: 'other', x: note.x - size.width - size.columnGap }
    const seeded = apply(workspace().create(), {
      type: 'batch',
      commands: [
        { type: 'insert', block: note },
        { type: 'insert', block: other },
      ],
    }).board
    const first = reserve(seeded, ['claude'])
    const run = first.runs[0]
    if (!run) throw new Error('Missing reservation')
    // A dragged or edited prompt can put a second reservation above the
    // incoming answer. On a compact reopen its launch height is the anchor.
    const { board } = apply(first, {
      type: 'startRun',
      id: 'pending',
      startedAt: note.createdAt,
      agent: 'claude',
      choice: { login: { kind: 'native' } },
      blockId: other.id,
      promptHeight: launch,
      slot: 1,
    })
    const answer = previewAnswer(board, {
      type: 'done',
      runId: run.id,
      sessionId: run.id,
      text: 'One answer',
      cwd: '',
      endedAt: note.createdAt,
      profile: run.profile,
      choice: run.choice,
    })
    const dimensions = new Map([
      [note.id, { width: 264, height: 88, detail: 46 }],
      [other.id, { width: 264, height: 490, detail: 490, cached }],
    ])
    const [point] = placeAnswer(answer, { dimensions, runHeights: new Map(), spacing: size })
    if (!point) throw new Error('Missing answer')
    for (const height of [46, 490]) {
      const pending = slotPosition({ position: other, fullHeight: height }, 1, size)
      expect(
        Math.abs(point.x - pending.x) >= 296 ||
          point.y >= pending.y + 158 ||
          point.y + 92 <= pending.y,
      ).toBe(true)
    }
  },
)

test('a long chain before a fork turns across rows and keeps the fork together', () => {
  const board = reserve(apply(workspace().create(), { type: 'insert', block: note }).board, [
    'claude',
  ])
  const run = board.runs[0]
  if (!run) throw new Error('Missing reservation')
  const answer = previewAnswer(board, {
    type: 'done',
    runId: run.id,
    sessionId: run.id,
    text: 'Six steps, then two options',
    cwd: '',
    endedAt: note.createdAt,
    profile: run.profile,
    choice: run.choice,
    blocks: Array.from({ length: 9 }, (_, index) => ({
      text: String(index),
      parent: index ? Math.min(index - 1, 6) : undefined,
      files: [],
    })),
  })
  const dimensions = new Map(
    answer.cards.map(({ id }, index) => {
      const height = 100 + (index % 3) * 40
      return [id, { width: size.width, height, detail: height }]
    }),
  )
  const positions = placeAnswer(answer, { dimensions, runHeights: new Map(), spacing: size })
  const stem = positions.slice(0, 7)
  expect(new Set(stem.map((p) => p.x)).size).toBeGreaterThanOrEqual(3)
  const [left, right] = positions.slice(7)
  if (!left || !right) throw new Error('Missing branches')
  expect(left.y).toBe(right.y)
  expect(right.x - left.x).toBeGreaterThanOrEqual(size.width + size.columnGap)
  for (const [index, point] of stem.entries())
    expect(left.y).toBeGreaterThanOrEqual(point.y + 100 + (index % 3) * 40 + size.rowGap)
})
