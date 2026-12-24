/** Exercise the same graph boundary as the canvas, including atomic undo and disk validation. */
import { expect, test } from 'vitest'
import {
  apply,
  type Arrow,
  type Board,
  type Command,
  parse,
  serialize,
} from '../../src/board-document'
import { BoardHistory } from '../../src/canvas/history'
import { example, note } from '../fixtures'

function connect(from: string, to: string, id = `${from}-${to}`): Command {
  return { type: 'connect', arrow: { id, from, to } }
}

const fork: Command = {
  type: 'batch',
  commands: [{ type: 'insert', block: { ...note, id: 'other' } }, connect('question', 'other')],
}
const merged = apply(example, {
  type: 'batch',
  commands: [
    fork,
    { type: 'insert', block: { ...note, id: 'merge' } },
    connect('answer', 'merge'),
    connect('other', 'merge'),
  ],
}).board

test('a fork and merge round-trip, with either incoming arrow removable and restorable', () => {
  expect(parse(serialize(merged))).toEqual(merged)
  expect(merged.arrows.filter((a) => a.to === 'merge').map((a) => a.from)).toEqual([
    'answer',
    'other',
  ])
  for (const id of ['answer-merge', 'other-merge']) {
    const result = apply(merged, { type: 'disconnect', id })
    expect(result.board.arrows).toHaveLength(3)
    expect(apply(result.board, result.undo).board).toEqual(merged)
  }
})

test.each<[Arrow, RegExp]>([
  [{ id: 'self', from: 'question', to: 'question' }, /itself/],
  [{ id: 'repeat', from: 'question', to: 'answer' }, /already exists/],
  [{ id: 'back', from: 'merge', to: 'question' }, /loop/],
  [{ id: 'a', from: 'other', to: 'answer' }, /duplicate/i],
  [{ id: 'missing', from: 'gone', to: 'answer' }, /missing block/],
  [{ id: 'missing', from: 'question', to: 'gone' }, /missing block/],
])('rejects $id arrows on command and load', (arrow, message) => {
  expect(() => apply(merged, { type: 'connect', arrow })).toThrow(message)
  expect(() => parse(JSON.stringify({ ...merged, arrows: [...merged.arrows, arrow] }))).toThrow(
    message,
  )
})

test('a failed batch publishes nothing, a connected child publishes and undoes as one', () => {
  const published: Board[] = []
  const history = new BoardHistory(example, (board) => published.push(board))
  expect(() =>
    history.dispatch({ type: 'batch', commands: [fork, connect('other', 'question')] }),
  ).toThrow(/loop/)
  history.replay('undo')
  expect(published).toEqual([])
  history.dispatch(fork)
  history.replay('undo')
  history.replay('redo')
  const withChild = apply(example, fork).board
  expect(published).toEqual([withChild, example, withChild])
})

test('deleting arrows and blocks together restores order, groups and all incident arrows', () => {
  const result = apply(merged, {
    type: 'batch',
    commands: [
      { type: 'disconnect', id: 'other-merge' },
      { type: 'remove', id: 'question' },
      { type: 'remove', id: 'answer' },
    ],
  })
  expect(result.board.arrows).toEqual([])
  expect(apply(result.board, result.undo).board).toEqual(merged)
})

test('title-only edits and undo advance the revision without losing the body', () => {
  const edit = apply(example, { type: 'edit', id: note.id, text: note.text, title: 'Topic' })
  expect(edit.board.blocks[0]).toMatchObject({ title: 'Topic', rev: 2 })
  expect(apply(edit.board, edit.undo).board.blocks[0]).toEqual({ ...note, rev: 3 })
})
