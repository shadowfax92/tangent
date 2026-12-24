import { test, expect } from 'vitest'
import { apply, emptyBoard, parse, serialize } from '../../src/board-document'
import { BoardHistory } from '../../src/canvas/history'
import { example, invalidBoards, note } from '../fixtures'

test('round trips every v1 field without losing run or group metadata', () => {
  expect(parse(serialize(example))).toEqual(example)
  expect(JSON.parse(serialize(emptyBoard('first')))).toEqual({
    version: 1,
    id: 'first',
    title: 'Untitled',
    workdir: null,
    blocks: [],
    arrows: [],
    groups: [],
    runs: [],
    view: { x: 0, y: 0, zoom: 1 },
  })
})

test.each(invalidBoards)('rejects $name', ({ value, message }) => {
  expect(() => parse(JSON.stringify(value))).toThrow(message)
})

test('rejects malformed, incomplete and unrecognized data instead of silently dropping it', () => {
  expect(() => parse('{')).toThrow(/valid JSON/)
  expect(() => parse(JSON.stringify({ ...example, runs: undefined }))).toThrow(/runs/)
  expect(() => parse(JSON.stringify({ ...example, other: 123 }))).toThrow(/other/)
  expect(() => parse(JSON.stringify({ ...example, blocks: [note, note] }))).toThrow(/duplicate/i)
  expect(() => serialize({ ...example, view: { x: 0, y: 0, zoom: NaN } })).toThrow(/zoom/)
})

test('deleting a connected block and undoing restores order, arrows and membership', () => {
  const removed = apply(example, { type: 'remove', id: note.id })
  expect(removed.board.arrows).toEqual([])
  expect(removed.board.groups[0]?.blockIds).toEqual(['answer'])
  expect(apply(removed.board, removed.undo).board).toEqual(example)
})

test('only changes to content advance revisions, including undo', () => {
  const edited = apply(example, { type: 'edit', id: note.id, text: 'Another question' })
  const moved = apply(edited.board, { type: 'move', id: note.id, x: 1, y: 2 })
  expect(moved.board.blocks[0]?.rev).toBe(2)
  const back = apply(moved.board, moved.undo)
  expect(back.board).toEqual(edited.board)
  expect(apply(back.board, edited.undo).board.blocks[0]).toEqual({ ...note, rev: 3 })
  expect(example.blocks[0]?.rev).toBe(1)
})

test('publishes intermediate edits but undoes a typing session together and discards stale redo', () => {
  let current = emptyBoard('a')
  const history = new BoardHistory(current, (board) => {
    current = board
  })
  history.dispatch({ type: 'insert', block: note })
  for (const text of ['o', 'ok']) {
    history.dispatch({ type: 'edit', id: note.id, text }, 'typing')
    expect(current.blocks[0]?.text).toBe(text)
  }
  history.replay('undo')
  expect(current.blocks[0]?.text).toBe(note.text)
  history.replay('undo')
  expect(current.blocks).toEqual([])
  history.replay('redo')
  expect(current.blocks[0]?.text).toBe(note.text)
  history.dispatch({ type: 'view', view: example.view })
  history.replay('redo')
  expect(current.blocks[0]?.text).toBe(note.text)
  history.replay('undo')
  expect(current.view.zoom).toBe(1)
})

test('changing board settings is reversible and leaves block revisions alone', () => {
  const { board, undo } = apply(example, {
    type: 'settings',
    settings: { title: 'Exploration', workdir: null },
  })
  expect(board).toEqual({ ...example, title: 'Exploration', workdir: null })
  expect(apply(board, undo).board).toEqual(example)
})

test('instruction edits preserve raw whitespace and undo only the text, never the revision', () => {
  const blank = apply(example, { type: 'setInstructions', text: '  \n' }).board
  expect(parse(serialize(blank))).toEqual({ ...example, instructions: '  \n' })
  const text = '  # Literal heading\nAnswer in తెలుగు.\n'
  const edited = apply(blank, { type: 'setInstructions', text })
  expect(parse(serialize(edited.board))).toEqual({
    ...example,
    instructions: text,
    instructionsRev: 1,
  })
  expect(apply(edited.board, { type: 'setInstructions', text }).board).toBe(edited.board)
  const settings = { title: 'New name', workdir: '/other' }
  const renamed = apply(edited.board, { type: 'settings', settings }).board
  const clear = apply(renamed, { type: 'setInstructions', text: '' })
  expect(parse(serialize(clear.board))).toEqual({ ...example, ...settings, instructionsRev: 2 })
  const restored = apply(clear.board, clear.undo).board
  expect(restored).toEqual({ ...renamed, instructionsRev: 3 })
  const back = apply(restored, edited.undo)
  expect(back.board).toEqual({ ...blank, ...settings, instructionsRev: 4 })
  expect(apply(back.board, back.undo).board).toEqual({ ...renamed, instructionsRev: 5 })
})

test('v1 rejects ambiguous instruction revisions on read and write', () => {
  for (const fields of [
    { instructions: 'Missing revision' },
    { instructionsRev: 0 },
    { instructionsRev: 1.5 },
    { instructionsRev: Number.MAX_SAFE_INTEGER + 1 },
    ...[-1, 0, 2].map((instructionsRev) => ({
      instructionsRev: 1,
      runs: example.runs.map((run) => ({ ...run, instructionsRev })),
    })),
  ]) {
    const invalid = { ...example, ...fields }
    expect(() => parse(JSON.stringify(invalid))).toThrow(/instructions/i)
    expect(() => serialize(invalid)).toThrow(/instructions/i)
  }
  expect(() => parse(JSON.stringify({ ...example, instructions: 9 }))).toThrow(/instructions/)
})

test('focused instruction undo and redo stop at other actions, including an arriving answer', () => {
  const history = new BoardHistory(example, () => {})
  for (const text of ['A', 'AB'])
    history.dispatch({ type: 'setInstructions', text }, 'instructions')
  history.update({
    type: 'startRun',
    id: 'new',
    agent: 'claude',
    blockId: note.id,
    choice: { login: { kind: 'ark-auto' } },
    slot: 1,
    startedAt: note.createdAt,
  })
  history.dispatch({
    type: 'finishRun',
    position: { x: 0, y: 1 },
    result: {
      type: 'done',
      runId: 'new',
      sessionId: 'new',
      text: 'Arrived',
      profile: 'test',
      choice: { login: { kind: 'ark-auto' } },
      cwd: '/example',
      endedAt: note.createdAt,
    },
  })
  history.dispatch({ type: 'setInstructions', text: 'ABC' }, 'instructions')
  history.replay('undo', 'setInstructions')
  history.replay('undo', 'setInstructions')
  expect(history.current.blocks.at(-1)?.text).toBe('Arrived')
  expect(history.current.instructions).toBe('AB')
  history.replay('undo')
  history.replay('undo', 'setInstructions')
  expect(history.current.instructions).toBeUndefined()
  history.replay('redo', 'setInstructions')
  history.replay('redo', 'setInstructions')
  expect(history.current.blocks).toEqual(example.blocks)
  history.replay('redo')
  expect(history.current.blocks.at(-1)?.text).toBe('Arrived')
})

test('an exhausted instruction counter cannot publish an unsavable edit, even on undo', () => {
  const board = { ...example, instructionsRev: Number.MAX_SAFE_INTEGER - 1 }
  const history = new BoardHistory(board, (next) => {
    serialize(next)
  })
  history.dispatch({ type: 'setInstructions', text: 'Last valid edit' })
  const last = history.current
  history.dispatch({ type: 'setInstructions', text: 'Would overflow' })
  history.replay('undo')
  expect(history.current).toBe(last)
  expect(last.instructionsRev).toBe(Number.MAX_SAFE_INTEGER)
})

test('v1 emits optional group arrows only while used', () => {
  const old = JSON.parse(serialize(example))
  expect(old.groups[0]).not.toHaveProperty('arrows')
  expect(old).not.toHaveProperty('instructions')
  expect(old).not.toHaveProperty('instructionsRev')
  const next = {
    ...example,
    blocks: [...example.blocks, { ...note, id: 'new' }],
    groups: example.groups.map((g) => ({ ...g, arrows: [{ id: 'all', to: 'new' }] })),
  }
  expect(parse(serialize(next))).toEqual(next)
})
