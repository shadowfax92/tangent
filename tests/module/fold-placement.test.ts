/** The document's occupied space includes never-mounted blocks and run slots. */
import { expect, test } from 'vitest'
import { hiddenObstacles } from '../../src/canvas/answerLayout'
import { runSlots } from '../../src/canvas/placement'
import { example, note } from '../fixtures'

test('hidden blocks and all four failed run anchors reserve separate columns', () => {
  const parent = { ...note, x: 0, y: 0 }
  const hidden = { ...note, id: 'hidden', x: 0, y: 92 }
  const prior = example.runs[0]
  if (!prior) throw Error('Missing fixture run')
  const failed = {
    ...prior,
    status: 'failed' as const,
    blockId: hidden.id,
    slot: 1,
    promptHeight: 300,
  }
  const board = { blocks: [parent, hidden], runs: [failed], groups: [], arrows: [] }
  const spacing = {
    width: 264,
    height: 46,
    rowGap: 46,
    columnGap: 32,
    cardHeight: 112,
    minWidth: 96,
  }
  const dimensions = new Map([
    [hidden.id, { width: 264, height: 500, visible: 240, cached: 46, detail: 500 }],
  ])
  const layout = { spacing, dimensions, runHeights: new Map([[failed.id, 230]]) }
  const boxes = hiddenObstacles(board, layout, { block: parent.id })
  expect(boxes).toEqual([
    { x: 0, y: 92, width: 264, height: 500 },
    { x: 296, y: 184, width: 264, height: 684 },
  ])
  const slots = runSlots(
    { id: parent.id, position: parent },
    [],
    board,
    ['claude', 'agy'],
    spacing,
    boxes,
  )
  expect(slots.map((s) => s.slot)).toEqual([2, 3])
  expect(hiddenObstacles(board, layout, { block: parent.id, retry: failed.id })).toEqual(
    boxes.slice(0, 1),
  )
})
