/** Exercise groups through the same document boundary used by editing, history and disk. */
import { expect, test } from 'vitest'
import {
  apply,
  groupStatus,
  parse,
  pathOf,
  serialize,
  type Board,
  type Command,
  type Run,
} from '../../src/board-document'
import { example, note } from '../fixtures'

const board: Board = {
  ...example,
  blocks: [...example.blocks, { ...note, id: 'third', y: 210, text: 'Next?' }],
  arrows: [...example.arrows, { id: 'b', from: 'answer', to: 'third' }],
  groups: [],
}
const collapse = { type: 'group', id: 'g', blockIds: ['answer', note.id] } as const

test('collapse, rename, expand, regroup and ungroup are reversible without changing the graph or context', () => {
  let current = board
  for (const command of [
    { ...collapse, blockIds: [...collapse.blockIds] },
    { type: 'setGroup', id: 'g', title: 'Earlier work' },
    { type: 'setGroup', id: 'g', collapsed: false },
    { type: 'group', id: 'other', blockIds: ['third', 'answer'] },
    { type: 'ungroup', id: 'other' },
  ] satisfies Command[]) {
    const next = apply(current, command)
    expect(apply(next.board, next.undo).board).toEqual(current)
    current = parse(serialize(next.board))
    expect(pathOf(current, 'third')).toEqual(pathOf(board, 'third'))
    expect(current.blocks).toEqual(board.blocks)
    expect(current.arrows).toEqual(board.arrows)
    if (command.type === 'group') {
      expect(current.groups.at(-1)).toMatchObject({
        collapsed: true,
        title: command.id === 'g' ? note.text : 'Comparing definitions',
      })
    }
  }
  expect(current.groups).toEqual([
    { id: 'g', title: 'Earlier work', blockIds: [note.id], collapsed: false },
  ])
})

test('invalid membership fails on command and load, and deleting the last member removes the card', () => {
  for (const blockIds of [['answer'], ['third', 'missing'], ['third', 'answer', 'answer']]) {
    expect(() => apply(board, { ...collapse, blockIds })).toThrow()
  }
  expect(() => apply(example, { ...collapse, blockIds: [...collapse.blockIds] })).toThrow()
  for (const blockIds of [['answer'], ['missing']]) {
    const groups = [...example.groups, { id: 'bad', blockIds, title: '', collapsed: true }]
    expect(() => parse(JSON.stringify({ ...example, groups }))).toThrow(
      /missing or already grouped/i,
    )
  }
  const result = apply(example, {
    type: 'batch',
    commands: example.blocks.map(({ id }) => ({ type: 'remove', id })),
  })
  expect(result.board.groups).toEqual([])
  expect(apply(result.board, result.undo).board).toEqual(example)
})

test('run summaries count each prompt or answer run once and exclude unrelated paths', () => {
  const [run] = example.runs
  const [group] = example.groups
  if (!run || !group) throw new Error('Missing run fixture')
  const runs: Run[] = [
    run,
    { ...run, id: 'other', blockId: 'third', outputs: [] },
    { ...run, id: 'another', outputs: [] },
    { ...run, id: 'busy', status: 'running', outputs: [] },
  ]
  expect(groupStatus({ ...board, runs }, group)).toBe('2 blocks · 2 done · 1 running')
  expect(groupStatus(example, group)).toBe('2 blocks · all done')
  expect(groupStatus({ ...board, runs: [] }, group)).toBe('2 blocks')
  expect(groupStatus({ ...board, runs }, { ...group, blockIds: ['answer'] })).toBe(
    '1 block · all done',
  )
})

test('regrouping part of a feeding group preserves paths through undo and redo', () => {
  let current: Board = {
    ...board,
    arrows: example.arrows,
    groups: example.groups.map((g) => ({ ...g, arrows: [{ id: 'all', to: 'third' }] })),
  }
  const expected = pathOf(current, 'third')
  for (const command of [
    { type: 'setGroup', id: 'one', collapsed: false },
    { type: 'group', id: 'other', blockIds: ['answer', 'third'] },
    { type: 'ungroup', id: 'one' },
    { type: 'ungroup', id: 'other' },
  ] satisfies Command[]) {
    const result = apply(current, command)
    const back = apply(result.board, result.undo)
    expect(back.board).toEqual(current)
    expect(apply(back.board, back.undo).board).toEqual(result.board)
    current = parse(serialize(result.board))
    expect(current.blocks).toEqual(board.blocks)
    expect(pathOf(current, 'third')).toEqual(expected)
  }
})
