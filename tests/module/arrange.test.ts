/** Exercise layout through the move commands consumed by history and the board store. */
import { expect, test } from 'vitest'
import { apply, emptyBoard, type Board } from '../../src/board-document'
import { arrange } from '../../src/canvas/arrange'
import { note } from '../fixtures'
import { next, source, trip } from '../answer-fixture'

const size = { width: 264, height: 46, minWidth: 96, columnGap: 32, rowGap: 46, cardHeight: 112 }

function graph(ids: string[], links: string[]): Board {
  return {
    ...emptyBoard('layout'),
    blocks: ids.map((id) => ({ ...note, id })),
    arrows: links.map((id) => ({ id, from: id.charAt(0), to: id.charAt(1) })),
  }
}

test('a fork fans out, rejoins below its tallest branch and leaves a free Tab row', () => {
  const board = graph(['a', 'b', 'c', 'd'], ['ab', 'ac', 'bd', 'cd'])
  const sizes = new Map([
    ['b', { width: 480, height: 610 }],
    ['c', { width: 280, height: 100 }],
  ])
  const commands = arrange(board, new Set(), sizes, size)
  const result = apply(board, { type: 'batch', commands })
  const [a, b, c, d] = result.board.blocks
  if (!a || !b || !c || !d) throw new Error('Missing branch')
  expect(b.y).toBe(c.y)
  expect(b.y - a.y).toBeGreaterThanOrEqual(size.height * 2 + size.rowGap)
  expect(b.x + 480 <= c.x || c.x + 280 <= b.x).toBe(true)
  expect(d.y - b.y).toBeGreaterThanOrEqual(610 + size.rowGap + size.height)
  for (const join of [a, d]) {
    expect(join.x).toBeGreaterThan(Math.min(b.x, c.x))
    expect(join.x).toBeLessThan(Math.max(b.x, c.x))
  }
  expect(result.board.arrows).toEqual(board.arrows)
  expect(apply(result.board, result.undo).board).toEqual(board)
  expect(
    apply(result.board, {
      type: 'batch',
      commands: arrange(result.board, new Set(), sizes, size),
    }).board,
  ).toBe(result.board)
})

test('packs disconnected notes into rows and keeps a selection clear of stationary obstacles', () => {
  const board = graph(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'fixed'], [])
  const selected = new Set(board.blocks.slice(0, -1).map(({ id }) => id))
  const sizes = new Map([['fixed', { width: 370, height: 550 }]])
  const result = apply(board, { type: 'batch', commands: arrange(board, selected, sizes, size) })
  const moved = result.board.blocks.slice(0, -1)
  const fixed = result.board.blocks.at(-1)
  if (!fixed) throw new Error('Missing obstacle')
  expect(fixed).toBe(board.blocks.at(-1))
  expect(new Set(moved.map((b) => b.y)).size).toBeGreaterThan(1)
  for (const b of moved) {
    expect(
      b.x >= fixed.x + 370 ||
        b.x + size.width <= fixed.x ||
        b.y >= fixed.y + 550 ||
        b.y + size.height <= fixed.y,
    ).toBe(true)
    for (const other of moved) {
      if (b !== other)
        expect(
          Math.abs(b.x - other.x) >= size.width || Math.abs(b.y - other.y) >= size.height,
        ).toBe(true)
    }
  }
})

test('a collapsed branch stays together through a projected cycle and clears a pending run', () => {
  // The document is acyclic, but grouping a and c creates group -> b -> group.
  const board = graph(['a', 'b', 'c', 'd'], ['ab', 'bc', 'cd'])
  board.groups.push({ id: 'b', title: 'Branch', collapsed: true, blockIds: ['a', 'c'] })
  board.runs.push({
    id: 'pending',
    blockId: 'a',
    slot: 1,
    status: 'running',
    agent: 'claude',
    profile: 'test',
    cwd: '/example',
    inputs: [],
    outputs: [],
    start: 'fresh',
    startedAt: note.createdAt,
    promptHeight: 300,
  })
  const commands = arrange(board, new Set(), new Map(), size)
  const result = apply(board, { type: 'batch', commands })
  const [a, b, c, d] = result.board.blocks
  if (!a || !b || !c || !d) throw new Error('Missing branch')
  const right = Math.max(a.x + size.width * 2 + size.columnGap, c.x + size.width)
  const bottom = Math.max(a.y + 300 + size.rowGap + size.cardHeight, c.y + size.height)
  expect(
    c.x >= a.x + size.width * 2 + size.columnGap ||
      c.x + size.width <= a.x ||
      c.y >= a.y + 300 + size.rowGap + size.cardHeight ||
      c.y + size.height <= a.y,
  ).toBe(true)
  for (const outside of [b, d]) {
    expect(
      outside.x >= right + 12 ||
        outside.x + size.width <= Math.min(a.x, c.x) - 12 ||
        outside.y >= bottom + 12 ||
        outside.y + size.height <= Math.min(a.y, c.y) - 34,
    ).toBe(true)
  }
  expect(result.board.groups).toEqual(board.groups)
  expect(result.board.runs).toEqual(board.runs)
  expect(apply(result.board, result.undo).board).toEqual(board)
})

test('a partial group selection reflows inside its own outline without moving a sibling or surrounding notes', () => {
  const board = graph(['a', 'b', 'sibling', 'other'], ['ab'])
  board.groups.push({ id: 'g', title: 'Branch', collapsed: false, blockIds: ['a', 'b', 'sibling'] })
  const [a, b, sibling, other] = board.blocks
  if (!a || !b || !sibling || !other) throw new Error('Missing fixture')
  sibling.x = 340
  other.y = 110
  const selected = new Set(['a', 'b'])
  const commands = arrange(board, selected, new Map(), size)
  const result = apply(board, { type: 'batch', commands })
  const [parent, child] = result.board.blocks
  if (!parent || !child) throw new Error('Missing blocks')
  expect(child.y).toBeGreaterThan(parent.y + size.height)
  expect(result.board.blocks.slice(2)).toEqual([sibling, other])
  expect(
    Math.min(parent.x, child.x, sibling.x) >= other.x + size.width + 12 ||
      Math.max(parent.y, child.y, sibling.y) + size.height + 12 <= other.y,
  ).toBe(true)
  expect(apply(result.board, result.undo).board).toEqual(board)
})

test('a selection follows arrows across a partially selected group boundary', () => {
  const board = graph(['a', 'b', 's'], ['ab'])
  board.groups.push({ id: 'g', title: 'Group', collapsed: false, blockIds: ['a', 's'] })
  const [a, b, sibling] = board.blocks
  if (!a || !b || !sibling) throw new Error('Missing fixture')
  a.y = sibling.y = 500
  b.y = 10
  sibling.x = 450
  const commands = arrange(board, new Set(['a', 'b']), new Map(), size)
  const result = apply(board, { type: 'batch', commands })
  const [parent, child] = result.board.blocks
  if (!parent || !child) throw new Error('Missing branch')
  expect(child.y).toBeGreaterThan(Math.max(parent.y, sibling.y) + size.height)
  expect(result.board.blocks[2]).toBe(sibling)
})

test('Auto arrange ranks a group-fed prompt below the full group', () => {
  const board = graph(['t', 'a', 'b', 'u', 'v', 'w'], ['ab', 'tu', 'uv', 'vw'])
  board.groups = [
    {
      id: 'g',
      blockIds: ['a', 'b'],
      title: 'Source',
      collapsed: true,
      arrows: [{ id: 'all', to: 't' }],
    },
  ]
  const commands = arrange(board, new Set(), new Map(), size)
  const [target, ...members] = apply(board, { type: 'batch', commands }).board.blocks.slice(0, 3)
  expect(target?.y).toBeGreaterThan(Math.max(...members.map((b) => b.y)) + size.height)
})

test('answer context never adds ranks or changes placement', () => {
  const board = trip()
  function moves(parts?: true) {
    const linked = apply(board, {
      type: 'connect',
      arrow: { id: 'follow', from: source, to: next.id, parts },
    }).board
    return arrange(linked, new Set(), new Map(), size)
  }
  expect(moves(true)).toEqual(moves())
})
