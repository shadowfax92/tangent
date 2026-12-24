/** Exercise answer context at the document boundary, including old v1 paths. */
import { expect, test } from 'vitest'
import {
  apply,
  changedAbove,
  parse,
  pathOf,
  planRun,
  serialize,
  type Board,
} from '../../src/board-document'
import { answer, dozen, next, source, target, trip } from '../answer-fixture'
import { note } from '../fixtures'

const link = { id: 'walk', from: source, to: next.id }
const ids = (board: Board, id = next.id) => pathOf(board, id).inputs.map((i) => i.blockId)

test('one expanded arrow includes all levels of its answer in reading order and no other branch', () => {
  const board = apply(trip(dozen), {
    type: 'batch',
    commands: [
      { type: 'insert', block: { ...note, id: 'other' } },
      { type: 'connect', arrow: { id: 'side', from: source, to: 'other' } },
      { type: 'connect', arrow: { ...link, parts: true } },
    ],
  }).board
  expect(ids(board)).toEqual([
    note.id,
    source,
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => `${source}.${n}`),
    next.id,
  ])
  expect(pathOf(board, next.id).messages[3]).toEqual({
    id: 4,
    type: 'ai',
    message: 'Stage 2',
    references: { attachments: ['assets/map.txt'] },
  })
  expect(parse(serialize(board))).toEqual(board)
})

function expanded(board = trip(), from = source) {
  return apply(board, { type: 'connect', arrow: { ...link, from, parts: true } }).board
}

test('extra parts share the parent save, but another source or a changed part requires a fresh start', () => {
  const board = expanded()
  expect(planRun(board, next.id, target)).toEqual({
    start: 'continued',
    parentRunId: 'trip',
    forkFrom: 'save-trip',
    messages: [
      { id: 2, type: 'ai', message: 'Two routes' },
      { id: 6, type: 'user', message: next.text },
    ],
  })
  const card = apply(board, { type: 'setParts', id: link.id, parts: false }).board
  expect(planRun(card, next.id, target)).toMatchObject({
    start: 'continued',
    forkFrom: 'save-trip',
    messages: [
      { id: 2, type: 'ai', message: 'Two routes' },
      { id: 3, type: 'user', message: next.text },
    ],
  })
  const extra = apply(board, {
    type: 'batch',
    commands: [
      { type: 'insert', block: { ...note, id: 'extra' } },
      { type: 'connect', arrow: { id: 'extra', from: 'extra', to: `${source}.2` } },
    ],
  }).board
  expect(planRun(extra, next.id, target)).toMatchObject({ startReason: 'edited above' })
  const merged = apply(board, {
    type: 'connect',
    arrow: { id: 'also', from: `${source}.1`, to: next.id },
  }).board
  expect(ids(merged)).toEqual(ids(board))
  expect(planRun(merged, next.id, target)).toMatchObject({ startReason: 'merge' })
  const changed = apply(board, { type: 'edit', id: `${source}.2`, text: 'Edited' }).board
  expect(planRun(changed, next.id, target)).toMatchObject({ startReason: 'edited above' })
  const instructions = apply(board, { type: 'setInstructions', text: 'Use SI' }).board
  expect(planRun(instructions, next.id, target)).toMatchObject({
    startReason: 'board instructions changed',
  })
  expect(
    planRun(board, next.id, { ...target, choice: { ...target.choice, modelId: 'different' } }),
  ).toMatchObject({ startReason: 'model changed' })
})

test('switch and undo change the current path without rewriting a saved run or a legacy merge', () => {
  const legacy = apply(trip(dozen), {
    type: 'batch',
    commands: [
      { type: 'connect', arrow: link },
      { type: 'insert', block: { ...note, id: 'manual' } },
      { type: 'connect', arrow: { id: 'ten', from: `${source}.10`, to: 'manual' } },
      { type: 'connect', arrow: { id: 'two', from: `${source}.2`, to: 'manual' } },
    ],
  }).board
  const original = answer(legacy, next.id, 'saved', [{ text: 'Here', files: [] }])
  const before = serialize(original)
  const change = apply(original, { type: 'setParts', id: link.id, parts: true })
  expect(ids(change.board)).toHaveLength(14)
  expect(ids(change.board, 'manual')).toEqual([
    note.id,
    source,
    `${source}.1`,
    `${source}.10`,
    `${source}.2`,
    'manual',
  ])
  expect(changedAbove(change.board, 'answer-saved')?.id).toBe(`${source}.1`)
  expect(change.board.runs).toEqual(original.runs)
  const undo = apply(change.board, change.undo)
  expect(serialize(undo.board)).toBe(before)
  expect(changedAbove(undo.board, 'answer-saved')).toBeUndefined()
  expect(apply(undo.board, undo.undo).board).toEqual(change.board)
  for (const parts of [false, 'true', 1, null]) {
    expect(() => parse(JSON.stringify({ ...legacy, arrows: [{ ...link, parts }] }))).toThrow(
      /parts/,
    )
  }
})

test('reject loops at opt-in, at load and when adding back-links into a part', () => {
  const back = { id: 'back', from: next.id, to: `${source}.2` }
  const board = apply(trip(), {
    type: 'batch',
    commands: [
      { type: 'connect', arrow: back },
      { type: 'connect', arrow: link },
    ],
  }).board
  expect(() => apply(board, { type: 'setParts', id: link.id, parts: true })).toThrow(/loop/)
  const arrows = board.arrows.map((a) => (a.id === link.id ? { ...a, parts: true } : a))
  expect(() => parse(JSON.stringify({ ...board, arrows }))).toThrow(/loop/)
  expect(() => apply(expanded(), { type: 'connect', arrow: back })).toThrow(/loop/)
  expect(() =>
    apply(trip(), { type: 'connect', arrow: { ...link, parts: true, to: `${source}.2` } }),
  ).toThrow(/loop/)
})

test('only surviving generated links count, even after grouping, relinking, deletion and reruns', () => {
  const ridge = `${source}.1`
  const summit = `${source}.2`
  const valley = `${source}.3`
  const subtree = expanded(trip(), ridge)
  expect(ids(subtree)).toEqual([note.id, source, ridge, summit, next.id])
  const manual = apply(subtree, {
    type: 'connect',
    arrow: { id: 'hand', from: ridge, to: valley },
  }).board
  expect(ids(manual)).toEqual(ids(subtree))
  const grouped = apply(manual, { type: 'group', id: 'hidden', blockIds: [summit, valley] }).board
  expect(ids(grouped)).toEqual(ids(subtree))
  const answered = answer(grouped, next.id, 'saved', [{ text: 'Here', files: [] }])
  const again = answer(answered, note.id, 'again', dozen)
  expect(ids(again)).toEqual(ids(subtree))
  expect(changedAbove(again, 'answer-saved')).toBeUndefined()
  const cut = apply(again, { type: 'disconnect', id: 'reply-trip.2' })
  const redrawn = apply(cut.board, {
    type: 'connect',
    arrow: { id: 'redraw', from: ridge, to: summit },
  }).board
  expect(ids(redrawn)).toEqual([note.id, source, ridge, next.id])
  expect(changedAbove(redrawn, 'answer-saved')?.id).toBe(summit)
  expect(apply(cut.board, cut.undo).board).toEqual(again)
  const removed = apply(again, { type: 'remove', id: summit })
  expect(changedAbove(removed.board, 'answer-saved')).toEqual({ id: summit, deleted: true })
  expect(changedAbove(apply(removed.board, removed.undo).board, 'answer-saved')).toBeUndefined()
  const edited = apply(again, { type: 'edit', id: summit, text: 'Revised' })
  expect(changedAbove(edited.board, 'answer-saved')?.id).toBe(summit)
  expect(changedAbove(apply(edited.board, edited.undo).board, 'answer-saved')?.id).toBe(summit)
})

test('group dissolution preserves the exact path even when it links two parts of one answer', () => {
  const board = apply(expanded(trip(), `${source}.1`), {
    type: 'batch',
    commands: [
      { type: 'group', id: 'branch', blockIds: [note.id, `${source}.1`] },
      { type: 'connectGroup', group: 'branch', arrow: { id: 'across', to: `${source}.3` } },
      { type: 'insert', block: { ...note, id: 'follow' } },
      { type: 'connectGroup', group: 'branch', arrow: { id: 'out', to: 'follow' } },
    ],
  }).board
  const paths = (b: Board) => b.blocks.map(({ id }) => ids(b, id))
  const ungroup = apply(board, { type: 'ungroup', id: 'branch' })
  expect(paths(ungroup.board)).toEqual(paths(board))
  expect(ids(ungroup.board, 'follow')).toEqual([note.id, source, `${source}.1`, 'follow'])
  expect(ungroup.board.arrows.filter((a) => a.parts)).toHaveLength(1)
  expect(apply(ungroup.board, ungroup.undo).board).toEqual(board)
})

test('output provenance bounds expansion even on oversized or inconsistent saved records', () => {
  const oversized = trip([...dozen, { parent: 0, text: 'extra', files: [] }])
  expect(ids(expanded(oversized))).toHaveLength(14)
  const missing = trip()
  expect(ids(expanded({ ...missing, runs: [] }))).toEqual([note.id, source, next.id])
  const mismatch = {
    ...missing,
    blocks: missing.blocks.map((b) => (b.id === `${source}.1` ? { ...b, runId: 'different' } : b)),
  }
  expect(ids(expanded(mismatch))).toEqual([note.id, source, `${source}.3`, next.id])
})

test('two expanded subtrees from the same run use numeric order for their roots too', () => {
  const siblings = dozen.map((block, i) => ({
    ...block,
    parent: i === 0 ? undefined : i === 3 || i === 11 ? i - 1 : 0,
  }))
  const left = expanded(trip(siblings), `${source}.2`)
  const both = apply(left, {
    type: 'connect',
    arrow: { id: 'other', from: `${source}.10`, to: next.id, parts: true },
  }).board
  expect(ids(both)).toEqual([
    note.id,
    source,
    ...[2, 3, 10, 11].map((i) => `${source}.${i}`),
    next.id,
  ])
})
