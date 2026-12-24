/** All fork decisions use the real document graph, including hidden and multi-part answers. */
import { expect, test } from 'vitest'
import {
  apply,
  type Block,
  type Board,
  changedAbove,
  parse,
  pathOf,
  planRun,
  serialize,
} from '../../src/board-document'
import { example, note } from '../fixtures'

function arrow(from: string, to: string) {
  return { id: `${from}-${to}`, from, to }
}

const answer: Block = {
  ...note,
  id: 'answer',
  author: 'ai',
  text: 'Shared answer',
  runId: 'compare',
}
const left = { ...note, id: 'left', text: 'Left?' }
const right = { ...note, id: 'right', text: 'Right?' }
const choice = { login: { kind: 'ark-named', name: 'test' } } as const
const branch: Board = {
  ...example,
  runs: example.runs.map((run) => ({
    ...run,
    choice,
    models: { session: { id: 'one', source: 'config' } },
  })),
  blocks: [note, answer, left, right],
  arrows: [...example.arrows, arrow('answer', 'left'), arrow('answer', 'right')],
}

function plan(board: Board, id = 'left') {
  return planRun(board, id, { agent: 'claude', choice, profile: 'test', cwd: '/example' })
}

function edit(board: Board, id: string) {
  return apply(board, { type: 'edit', id, text: 'Revised' })
}

test('no answer starts fresh with the full path, siblings continue the same frozen run', () => {
  expect(plan(branch, note.id)).toEqual({
    start: 'fresh',
    startReason: 'first run',
    messages: pathOf(branch, note.id).messages,
  })
  for (const reply of [left, right]) {
    expect(plan(branch, reply.id)).toEqual({
      start: 'continued',
      parentRunId: 'compare',
      forkFrom: 'save',
      messages: [{ id: 3, type: 'user', message: reply.text }],
    })
  }
  const moved = apply(branch, { type: 'move', id: note.id, x: 345, y: 12 }).board
  expect(plan(moved)).toEqual(plan(branch))
  expect(changedAbove(moved, 'answer')).toBeUndefined()
})

test.each([
  ['codex', 'test', '/example'],
  ['claude', 'alternate', '/example'],
  ['claude', 'test', '/moved'],
] as const)('requires matching agent, profile and cwd (%s, %s, %s)', (agent, profile, cwd) => {
  expect(planRun(branch, 'left', { agent, choice, profile, cwd })).toEqual({
    start: 'fresh',
    startReason: profile === 'alternate' ? 'login changed' : 'different agent',
    messages: pathOf(branch, 'left').messages,
  })
})

test.each(['failed', 'cancelled', 'running'] as const)(
  'a %s run cannot be a parent even with a session id',
  (status) => {
    const board = { ...branch, runs: branch.runs.map((run) => ({ ...run, status })) }
    expect(plan(board).start).toBe('fresh')
  },
)

test('a merge on the walk forces full context, including when below the merge', () => {
  const board = apply(branch, { type: 'connect', arrow: arrow('right', 'left') }).board
  expect(plan(board)).toEqual({
    start: 'fresh',
    startReason: 'merge',
    messages: pathOf(board, 'left').messages,
  })
  const below = {
    ...board,
    blocks: [...board.blocks, { ...note, id: 'below' }],
    arrows: [...board.arrows, arrow('left', 'below')],
  }
  expect(plan(below, 'below')).toMatchObject({ start: 'fresh', startReason: 'merge' })
  expect(changedAbove(board, 'answer')).toBeUndefined()
})

test('a changed prompt is marked even after undo, editing the answer only invalidates its save', () => {
  const revised = edit(branch, note.id)
  const undone = apply(revised.board, revised.undo).board
  for (const board of [revised.board, undone]) {
    expect(changedAbove(board, 'answer')).toMatchObject({ id: note.id })
    expect(changedAbove(board, 'left')).toBeUndefined()
    expect(plan(board)).toMatchObject({ start: 'fresh', startReason: 'edited above' })
  }
  const edited = edit(branch, 'answer').board
  expect(changedAbove(edited, 'answer')).toBeUndefined()
  expect(plan(edited)).toMatchObject({ start: 'fresh', startReason: 'edited above' })
  expect(plan(edit(branch, 'right').board)).toEqual(plan(branch))
})

test('an added, removed or redirected ancestor is detected by identity, without storing a label', () => {
  const extra = { ...note, id: 'earlier' }
  const board = { ...branch, blocks: [...branch.blocks, extra] }
  const connected = apply(board, { type: 'connect', arrow: arrow('earlier', note.id) })
  const reopened = parse(serialize(connected.board))
  expect(changedAbove(reopened, 'answer')).toEqual(extra)
  expect(plan(reopened)).toMatchObject({ start: 'fresh', startReason: 'edited above' })
  expect(changedAbove(apply(reopened, connected.undo).board, 'answer')).toBeUndefined()

  const disconnected = apply(branch, { type: 'disconnect', id: 'a' }).board
  expect(plan(disconnected)).toMatchObject({ start: 'fresh', startReason: 'edited above' })
  const deleted = apply(board, { type: 'remove', id: note.id }).board
  expect(changedAbove(deleted, 'answer')).toMatchObject({ id: note.id, deleted: true })
  expect(plan(deleted).start).toBe('fresh')
})

test('a merge already seen by the earlier run is part of its save', () => {
  const board = {
    ...branch,
    blocks: [...branch.blocks, { ...note, id: 'a' }, { ...note, id: 'b' }],
    arrows: [...branch.arrows, arrow('a', note.id), arrow('b', note.id)],
  }
  const inputs = pathOf(board, note.id).inputs
  const merged = { ...board, runs: board.runs.map((run) => ({ ...run, inputs })) }
  expect(plan(merged).start).toBe('continued')
  const lost = apply(merged, { type: 'disconnect', id: 'a-question' }).board
  expect(changedAbove(lost, 'answer')?.id).toBe('a')
  expect(plan(lost).start).toBe('fresh')
})

test('a fork anchors on the selected part before all intervening user cards', () => {
  const parts = [answer, { ...answer, id: 'two', text: 'Ridge' }, { ...answer, id: 'three' }]
  const outputs = parts.map(({ id, rev }) => ({ blockId: id, rev }))
  const board = parse(
    serialize({
      ...branch,
      blocks: [note, ...parts, left, right],
      runs: branch.runs.map((run) => ({ ...run, outputs })),
      arrows: [
        ...example.arrows,
        arrow('answer', 'two'),
        arrow('answer', 'three'),
        arrow('two', 'left'),
        arrow('left', 'right'),
      ],
    }),
  )
  expect(plan(board, 'right')).toEqual({
    start: 'continued',
    parentRunId: 'compare',
    forkFrom: 'save',
    messages: [
      { id: 3, type: 'ai', message: 'Ridge' },
      { id: 4, type: 'user', message: left.text },
      { id: 5, type: 'user', message: right.text },
    ],
  })
  expect(plan(edit(board, 'three').board)).toMatchObject({
    start: 'fresh',
    startReason: 'edited above',
  })
  expect(plan(apply(board, { type: 'remove', id: 'three' }).board).start).toBe('fresh')
})

test('legacy answers, unknown models and conflicting evidence require full context', () => {
  const old = { ...branch, runs: example.runs }
  expect(plan(old)).toMatchObject({ start: 'fresh', startReason: 'identity unknown' })
  for (const models of [
    undefined,
    { session: { id: 'one', source: 'config' as const }, selectionChanged: true as const },
    {
      session: { id: 'one', source: 'config' as const },
      reported: { id: 'other', source: 'claude-usage' as const },
    },
  ]) {
    expect(plan({ ...branch, runs: branch.runs.map((run) => ({ ...run, models })) }).start).toBe(
      'fresh',
    )
  }
})

test('same resolved profile with a different login kind, pin or placeholder cannot authorize reuse', () => {
  expect(
    planRun(branch, 'left', {
      agent: 'claude',
      choice: { login: { kind: 'ark-auto' } },
      profile: 'test',
      cwd: '/example',
    }),
  ).toMatchObject({ startReason: 'login changed' })
  expect(
    planRun(branch, 'left', {
      agent: 'claude',
      choice: { ...choice, modelId: 'one' },
      profile: 'test',
      cwd: '/example',
    }),
  ).toMatchObject({ startReason: 'model changed' })
  expect(
    plan({
      ...branch,
      runs: branch.runs.map((run) => ({
        ...run,
        models: { session: { id: 'default', source: 'config' } },
      })),
    }),
  ).toMatchObject({ startReason: 'model unknown' })
  for (const changed of [
    { login: { kind: 'native' } },
    { login: { kind: 'ark-named', name: 'wrong' } },
    { ...choice, modelId: 'one' },
  ]) {
    expect(() =>
      parse(
        JSON.stringify({
          ...branch,
          runs: branch.runs.map((run) => ({ ...run, choice: changed })),
        }),
      ),
    ).toThrow(/Invalid/)
  }
})

test('two members force a merge, a lone answer can continue even beside a direct arrow', () => {
  const board = apply(branch, {
    type: 'connectGroup',
    group: 'one',
    arrow: { id: 'group', to: 'left' },
  }).board
  const target = { agent: 'claude', choice, profile: 'test', cwd: '/example' } as const
  for (const config of [
    target,
    { ...target, profile: 'alternate' },
    { ...target, choice: { ...choice, modelId: 'other' } },
  ]) {
    expect(planRun({ ...board, instructionsRev: 2 }, 'left', config)).toEqual({
      start: 'fresh',
      startReason: 'merge',
      messages: pathOf(board, 'left').messages,
    })
  }
  const one = { ...board, groups: board.groups.map((g) => ({ ...g, blockIds: ['answer'] })) }
  expect(plan(one)).toEqual(plan(branch))
  const live = apply(board, {
    type: 'startRun',
    id: 'summary',
    blockId: 'left',
    agent: 'claude',
    choice,
    slot: 0,
    startedAt: note.createdAt,
  }).board
  const done = apply(live, {
    type: 'finishRun',
    position: { x: 0, y: 0 },
    result: {
      type: 'done',
      choice,
      runId: 'summary',
      profile: 'test',
      cwd: '/example',
      sessionId: 'new',
      endedAt: note.createdAt,
      text: 'Summary',
      models: { session: { id: 'one', source: 'config' } },
    },
  }).board
  const follow = apply(done, {
    type: 'batch',
    commands: [
      { type: 'insert', block: { ...note, id: 'follow' } },
      { type: 'connect', arrow: arrow('answer-summary', 'follow') },
    ],
  }).board
  expect(plan(follow, 'follow')).toMatchObject({ start: 'continued', forkFrom: 'new' })
  expect(plan({ ...follow, instructionsRev: 1 }, 'follow')).toMatchObject({
    startReason: 'board instructions changed',
  })
  expect(
    planRun(follow, 'follow', { ...target, choice: { ...choice, modelId: 'other' } }),
  ).toMatchObject({ startReason: 'model changed' })
})
