/** Saved choices and history must survive graph edits without changing message inputs. */
import { expect, test } from 'vitest'
import { apply, type Command, parse, pathOf, serialize } from '../../src/board-document'
import { BoardHistory } from '../../src/canvas/history'
import { example, note } from '../fixtures'

const close = { type: 'setFolded', id: note.id, folded: true } as const

test('fold persists only the choice on the owner and keeps the complete agent path', () => {
  const { board, undo } = apply(example, close)
  expect(board.blocks[0]).toEqual({ ...note, folded: true })
  expect(board.blocks[1]).toBe(example.blocks[1])
  expect(board.runs).toBe(example.runs)
  expect(pathOf(board, 'answer')).toEqual(pathOf(example, 'answer'))
  expect(parse(serialize(board))).toEqual(board)
  expect(apply(board, close).board).toBe(board)
  expect(serialize(apply(board, undo).board)).toBe(serialize(example))
  expect(apply(example, { ...close, id: 'answer' }).board).toBe(example)
  expect(() => apply(example, { ...close, id: 'missing' })).toThrow(/Missing block/)
  const saved = (folded: unknown) =>
    JSON.stringify({ ...example, blocks: example.blocks.map((b) => ({ ...b, folded })) })
  expect(parse(saved(false))).toEqual(example)
  expect(parse(saved(true))).toEqual(board)
  expect(() => parse(saved('true'))).toThrow(/folded/)
})

test('removing the last ordinary child forgets the fold and undo restores edges before choices', () => {
  const other = { ...note, id: 'other' }
  const original = {
    ...example,
    blocks: [...example.blocks, other],
    arrows: [...example.arrows, { id: 'b', from: note.id, to: other.id }],
  }
  const history = new BoardHistory(original, () => {})
  history.dispatch(close)
  history.dispatch({ type: 'disconnect', id: 'b' })
  const folded = history.current
  expect(folded.blocks[0]?.folded).toBe(true)
  for (const gesture of [
    { type: 'disconnect', id: 'a' },
    { type: 'remove', id: 'answer' },
    { type: 'remove', id: note.id },
    { type: 'restoreGroups', groups: [], arrows: [] },
  ] satisfies Command[]) {
    history.dispatch(gesture)
    expect(serialize(history.current)).not.toContain('folded')
    expect(history.current.blocks.some((b) => b.folded)).toBe(false)
    history.replay('undo')
    expect(history.current).toEqual(folded)
    history.replay('redo')
    expect(history.current.blocks.some((b) => b.folded)).toBe(false)
    history.replay('undo')
  }
})
