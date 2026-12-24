/** One rule decides a card's width for drawing, arrows and placement, including
 * widths that earlier version 1 builds saved for other reasons. */
import { expect, test } from 'vitest'
import type { Block, Board } from '../../src/board-document'
import { arrowEdges } from '../../src/canvas/Arrows'
import type { CanvasNode } from '../../src/canvas/BlockNode'
import {
  cardWidth,
  imageOf,
  isIndented,
  resized,
  savedWidths,
  widthLimits,
} from '../../src/canvas/cardWidth'
import { replyPosition, runSlots } from '../../src/canvas/placement'
import { source, trip } from '../answer-fixture'
import { example, note } from '../fixtures'

const spacing = {
  width: 264,
  minWidth: 96,
  height: 46,
  cardHeight: 112,
  rowGap: 46,
  columnGap: 32,
}
const limits = widthLimits(spacing)
const photo = { name: 'plot.png', path: 'assets/plot.png', mediaType: 'image/png' }
const image: Block = { ...note, text: '', files: [photo] }

test('three columns and their gaps are the widest card', () => {
  expect(limits).toEqual({ base: 264, max: 856 })
})

test.each<[string, Block, { stacked: boolean; editing?: boolean }, number]>([
  ['an unsaved card', note, { stacked: false }, 264],
  ['an unsaved answer part', note, { stacked: true }, 264],
  ['an old indented column', { ...note, width: 160 }, { stacked: true }, 160],
  ['an old first part', { ...note, width: 264 }, { stacked: true }, 264],
  ['a resized card', { ...note, width: 330 }, { stacked: false }, 330],
  ['a resized answer part', { ...note, width: 520 }, { stacked: true }, 520],
  ['a card past the limit', { ...note, width: 1200 }, { stacked: false }, 856],
  ['a small image', { ...image, width: 96 }, { stacked: false }, 96],
  ['a huge image', { ...image, width: 1200 }, { stacked: false }, 1200],
  ['a small image with text', { ...image, text: 'Tide', width: 120 }, { stacked: false }, 264],
  ['an image with text', { ...image, text: 'Tide', width: 480 }, { stacked: false }, 480],
  ['a huge image with text', { ...image, text: 'Tide', width: 1200 }, { stacked: false }, 856],
  ['a small image in its editor', { ...image, width: 96 }, { stacked: false, editing: true }, 264],
  ['a wide image in its editor', { ...image, width: 480 }, { stacked: false, editing: true }, 480],
])('%s draws at its own width', (_name, block, how, expected) => {
  expect(cardWidth(block, how, limits)).toBe(expected)
})

test('only a single untitled image outside a stack fills its card', () => {
  expect(imageOf(image, { stacked: false })).toBe(photo)
  expect(imageOf(image, { stacked: true })).toBeUndefined()
  expect(imageOf(image, { stacked: false, editing: true })).toBeUndefined()
  expect(imageOf({ ...image, title: 'Tide' }, { stacked: false })).toBeUndefined()
  expect(imageOf({ ...image, files: [photo, photo] }, { stacked: false })).toBeUndefined()
  expect(
    imageOf({ ...image, files: [{ ...photo, mediaType: 'text/csv' }] }, { stacked: false }),
  ).toBeUndefined()
})

test('a gesture clamps, rounds and never pulls a narrow column out to the base', () => {
  expect(resized(264, 100.4, limits)).toBe(364)
  expect(resized(264, -50, limits)).toBe(264)
  expect(resized(800, 500, limits)).toBe(856)
  expect(resized(200, 0, limits)).toBe(200)
  expect(resized(200, -50, limits)).toBe(200)
  expect(resized(200, 30, limits)).toBe(230)
})

test('widths up to the base mark an old indented column, and only in a stack', () => {
  expect(isIndented({ ...note, width: 264 }, true, limits)).toBe(true)
  expect(isIndented({ ...note, width: 265 }, true, limits)).toBe(false)
  expect(isIndented({ ...note, width: 264 }, false, limits)).toBe(false)
  expect(isIndented(note, true, limits)).toBe(false)
})

// The drawing supplies these after measurement. Only the fields that decide a route matter.
function drawn(board: Board, stacked = false): CanvasNode[] {
  const widthOf = savedWidths(board.runs, spacing)
  return board.blocks.map(
    (block) =>
      ({
        id: block.id,
        type: 'block',
        position: { x: block.x, y: block.y },
        measured: { width: widthOf(block), height: 88 },
        data: { block, limits, stacked: stacked && !!block.runId, child: block.id.includes('.') },
      }) as CanvasNode,
  )
}

test('an old column keeps its gutter elbow, and a widened part takes the normal route', () => {
  function route(width?: number) {
    const board = trip([
      { text: 'Two routes', files: [] },
      { text: 'Ridge', parent: 0, files: [] },
    ])
    for (const block of board.blocks) if (block.runId) block.width = width
    const nodes = drawn(board, true)
    const edges = arrowEdges(
      board.arrows,
      { nodes, frames: [], groups: [], memberToCard: new Map() },
      new Set(),
      new Set(),
      spacing.columnGap,
      new Map(),
    )
    const part = board.blocks.find((b) => b.runId && b.id !== source)
    const edge = edges.find((e) => e.target === part?.id)
    return edge && { type: edge.type, from: edge.sourceHandle, to: edge.targetHandle }
  }
  const elbow = { type: 'answer', from: 'bottom', to: 'left' }
  const normal = { type: 'default', from: 'bottom', to: 'top' }
  expect(route(200)).toEqual(elbow)
  expect(route(264)).toEqual(elbow)
  expect(route(520)).toEqual(normal)
  expect(route()).toEqual(normal)
})

function column(width?: number): Board {
  const blocks = [0, 1, 2, 3].map(
    (i): Block => ({ ...note, id: `turn-${i}`, x: 100, y: i * 180, author: i % 2 ? 'ai' : 'user' }),
  )
  const last = blocks[3]
  if (last && width) last.width = width
  const arrows = [0, 1, 2].map((i) => ({ id: `a${i}`, from: `turn-${i}`, to: `turn-${i + 1}` }))
  return { ...example, blocks, arrows, groups: [], runs: [] }
}

test('a reply beside the last answer clears its real right edge', () => {
  function reply(width?: number) {
    const board = column(width)
    const nodes = drawn(board)
    const parent = nodes[3]
    if (!parent) throw Error('Missing answer')
    return replyPosition(parent, nodes, board, undefined, spacing)
  }
  expect(reply()).toEqual({ x: 396, y: 540 })
  expect(reply(700)).toEqual({ x: 832, y: 540 })
})

test('new answers skip every column that a wide or once-wide child really covers', () => {
  function slot(child: Partial<Block>) {
    const parent = { ...note, x: 0, y: 0 }
    const board = {
      blocks: [parent, { ...note, id: 'child', x: 0, y: 92, ...child }],
      arrows: [{ id: 'a', from: note.id, to: 'child' }],
      runs: [],
    }
    return runSlots({ id: note.id, position: parent }, [], board, ['claude'], spacing)[0]?.slot
  }
  expect(slot({})).toBe(1)
  expect(slot({ width: 560 })).toBe(2)
  expect(slot({ width: 561 })).toBe(3)
  // An image shrunk before it gained text still draws, and blocks, a whole column.
  expect(slot({ files: [photo], width: 96 })).toBe(1)
  expect(slot({ width: 5000 })).toBe(3)
})
