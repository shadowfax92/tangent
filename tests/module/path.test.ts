/** Exercise the public context rule independently of rendering, prompts and storage. */
import { expect, test } from 'vitest'
import { apply, emptyBoard, pathOf, type Block, type Board } from '../../src/board-document'
import { example, note } from '../fixtures'

function block(id: string, time = note.createdAt): Block {
  return { ...note, id, text: id, createdAt: time }
}

function graph(blocks: Block[], pairs: [string, string][]): Board {
  return {
    ...emptyBoard('board'),
    blocks,
    arrows: pairs.map(([from, to]) => ({ from, to, id: `${from}-${to}` })),
  }
}

test('a chain pairs full user and AI messages with the revisions used, even inside a collapsed group', () => {
  const board = apply(example, {
    type: 'batch',
    commands: [
      { type: 'insert', block: { ...block('reply'), text: '  More?\n\n**Why?**  ' } },
      { type: 'connect', arrow: { id: 'b', from: 'answer', to: 'reply' } },
    ],
  }).board
  expect(pathOf(board, 'reply')).toStrictEqual({
    messages: [
      { id: 1, type: 'user', message: note.text },
      {
        id: 2,
        type: 'ai',
        message: 'Comparing definitions\nHere are the differences.',
        references: { attachments: ['assets/abc.md'] },
      },
      { id: 3, type: 'user', message: '  More?\n\n**Why?**  ' },
    ],
    inputs: [
      { blockId: note.id, rev: 1 },
      { blockId: 'answer', rev: 3 },
      { blockId: 'reply', rev: 1 },
    ],
  })
})

test('an image alone has empty text and a board-relative attachment', () => {
  const files = [{ name: 'Cell.png', path: 'assets/abc.png', mediaType: 'image/png' }]
  const board = graph([{ ...note, files, text: '' }], [])
  expect(pathOf(board, note.id).messages).toStrictEqual([
    { id: 1, type: 'user', message: '', references: { attachments: ['assets/abc.png'] } },
  ])
})

const diamond = graph(
  [
    block('merge'),
    block('a'),
    block('b', '2026-12-22T10:59:59+02:00'),
    block('root'),
    block('other'),
  ],
  [
    ['root', 'a'],
    ['root', 'b'],
    ['a', 'merge'],
    ['b', 'merge'],
  ],
)

test('a fork excludes its sibling, downstream merge and unrelated blocks', () => {
  expect(pathOf(diamond, 'a').inputs.map((input) => input.blockId)).toEqual(['root', 'a'])
  expect(pathOf(diamond, 'root').messages).toEqual([{ id: 1, type: 'user', message: 'root' }])
})

test('a diamond sends its shared root once and orders ready branches by creation instant', () => {
  expect(pathOf(diamond, 'merge').messages.map((msg) => msg.message)).toEqual([
    'root',
    'b',
    'a',
    'merge',
  ])
})

test('a merge compares newly ready blocks with other roots and breaks equal times by id', () => {
  const board = graph(
    [block('z'), block('a'), block('A'), block('end')],
    [
      ['z', 'end'],
      ['a', 'end'],
      ['A', 'a'],
    ],
  )
  expect(pathOf(board, 'end').inputs.map((input) => input.blockId)).toEqual(['A', 'a', 'z', 'end'])
})

test('fractional seconds beyond milliseconds sort by time before id', () => {
  const board = graph(
    [
      block('a', '2026-12-22T09:00:00.1232Z'),
      block('b', '2026-12-22T09:00:00.123100Z'),
      block('c', '2026-12-22T04:00:00.1231-05:00'),
      block('end'),
    ],
    [
      ['c', 'end'],
      ['a', 'end'],
      ['b', 'end'],
    ],
  )
  expect(pathOf(board, 'end').inputs.map((input) => input.blockId)).toEqual(['b', 'c', 'a', 'end'])
})

test('moving every block and reordering storage leaves the path unchanged', () => {
  const moved = apply(diamond, {
    type: 'batch',
    commands: diamond.blocks.map(({ id }, i) => ({ type: 'move', id, x: -40 * i, y: 100 * i })),
  }).board
  expect(
    pathOf(
      {
        ...moved,
        blocks: moved.blocks.toReversed(),
        arrows: moved.arrows.toReversed(),
      },
      'merge',
    ),
  ).toStrictEqual(pathOf(diamond, 'merge'))
})

test('a missing selection cannot silently produce an empty prompt', () => {
  expect(() => pathOf(diamond, 'gone')).toThrow(/Missing block gone/)
})
