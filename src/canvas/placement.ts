/** Canvas placement is purely geometric. It never changes the order of blocks or arrows. */
import type { XYPosition } from '@xyflow/react'
import type { Agent } from '../agents'
import type { Board, Run } from '../board-document'
import type { Rect } from './arrange'
import type { FrameNode } from './Groups'
import type { CanvasNode } from './BlockNode'
import { savedWidths } from './cardWidth'

// React Flow also owns the passive endpoints for expanded groups. Counting
// their entire rectangles as obstacles would push member replies out of the group.
export function placementNodes(nodes: (CanvasNode | FrameNode)[]) {
  return nodes.filter((node): node is CanvasNode => node.type !== 'frame')
}

export function metrics() {
  const theme = getComputedStyle(document.documentElement)
  const px = (name: string) => Number.parseFloat(theme.getPropertyValue(name))
  return {
    width: px('--block-width'),
    minWidth: px('--image-min-width'),
    height: px('--block-height'),
    cardHeight: px('--run-height'),
    rowGap: px('--row-gap'),
    columnGap: px('--column-gap'),
  }
}

// Tab and the unscaled layout pass need the same clearance. More belongs
// to this window and never emits a move command when a reader opens it.
export function expandedHeight(node: HTMLElement) {
  const text = node.querySelector('.text')
  return node.offsetHeight + (text ? text.scrollHeight - text.clientHeight : 0)
}

type Parent = Pick<CanvasNode, 'position' | 'measured' | 'fullHeight'> & {
  // The projected card can be much smaller than its hidden members. A
  // new Tab or run must leave those rows free for the next expansion.
  memberBounds?: { width: number; height: number }
}
type Placed = Parent & { id: string }
// Hidden footprints have geometry but no React Flow node or selectable ID.
type Obstacle = Parent & { id?: string }

export function slotPosition(parent: Parent, slot: number, size = metrics()) {
  // Test and place a child on the same row it will occupy at normal zoom.
  const height = parent.fullHeight ?? parent.measured?.height ?? size.height
  return {
    x: parent.position.x + slot * (size.width + size.columnGap),
    y: parent.position.y + height + size.rowGap,
  }
}

export function hasRunCard(run: Run) {
  return run.status === 'running' || run.status === 'failed'
}

// Cards and both answer shapes use the current position, even after a drag.
// The live full-size measurement wins. A virtualized or compact prompt may
// have only its launch height, and older v1 runs may have neither.
export function runPosition(position: XYPosition, run: Run, fullHeight?: number, size = metrics()) {
  return slotPosition({ position, fullHeight: fullHeight ?? run.promptHeight }, run.slot, size)
}

// Run cards live outside the graph. Reserve their rectangles for both runs
// and Tab so a new child can never take a waiting answer's column.
function occupiedRow(
  parent: Placed,
  nodes: Obstacle[],
  runs: Run[],
  size: ReturnType<typeof metrics>,
) {
  const { width, height, columnGap, cardHeight, rowGap } = size
  const occupied: Parent[] = nodes.filter((node) => node.id !== parent.id)
  for (const run of runs) {
    if (!hasRunCard(run)) continue
    // The caller may have just measured an edited parent. Its pending cards
    // must move to that same row before we look for a free column.
    const origin =
      run.blockId === parent.id ? parent : nodes.find((node) => node.id === run.blockId)
    if (origin)
      occupied.push({
        position: runPosition(origin.position, run, origin.fullHeight, size),
        measured: { width, height: cardHeight },
      })
  }
  return ({ x, y }: XYPosition, reserve: number) =>
    occupied.some(
      ({ position, measured, fullHeight, memberBounds }) =>
        position.y < y + reserve + rowGap &&
        position.y +
          Math.max(fullHeight ?? 0, measured?.height ?? height, memberBounds?.height ?? 0) +
          rowGap >
          y &&
        position.x < x + width + columnGap &&
        x < position.x + Math.max(measured?.width ?? width, memberBounds?.width ?? 0) + columnGap,
    )
}

export function freeSlot(
  parent: Placed,
  nodes: Obstacle[],
  runs: Run[],
  mode: 'tab' | { runFrom: number } = 'tab',
  size = metrics(),
) {
  const blocked = occupiedRow(parent, nodes, runs, size)
  // Tab grows a fork outwards from its parent (centre, right, left).
  // Runs have durable nonnegative slots and always append in pick order.
  const { y } = slotPosition(parent, 0, size)
  const reserve = mode === 'tab' ? size.height : size.cardHeight
  for (let offset = 0; ; offset++) {
    const slot =
      mode === 'tab' ? (offset % 2 ? 1 : -1) * Math.ceil(offset / 2) : mode.runFrom + offset
    const x = parent.position.x + slot * (size.width + size.columnGap)
    if (!blocked({ x, y }, reserve)) return slot
  }
}

// A gap left by Stop is not the end of a branch. Append to the right of
// every direct child, including moved blocks and still-reserved columns.
// Compute the full batch before IPC so completion order cannot affect layout.
export function runSlots(
  parent: Placed,
  nodes: Placed[],
  board: Pick<Board, 'arrows' | 'runs' | 'blocks'>,
  choices: Agent[],
  size = metrics(),
  measured?: Rect[],
) {
  const children = new Set(board.arrows.filter((a) => a.from === parent.id).map((a) => a.to))
  const stride = size.width + size.columnGap
  const widthOf = savedWidths(board.runs, size)
  let next = 0
  // A collapsed group projects to one card. Its hidden children still own
  // their columns when the group expands again.
  for (const block of board.blocks) {
    if (!children.has(block.id)) continue
    const right = block.x + widthOf(block) + size.columnGap
    next = Math.max(next, Math.ceil((right - parent.position.x) / stride))
  }
  for (const run of board.runs) {
    if (run.blockId === parent.id && hasRunCard(run)) next = Math.max(next, run.slot + 1)
  }
  const space = occupiedSpace(nodes, board.runs, measured)
  return choices.map((agent) => {
    const slot = freeSlot(parent, space.nodes, space.runs, { runFrom: next }, size)
    next = slot + 1
    return { agent, slot }
  })
}

// A series of separate turns has no multi-block receipt to fold. After
// four aligned cards, start a fresh column. A fork, merge or horizontal
// drag breaks the sequence. Never move the earlier turns to make room.
function endsColumn(parent: Placed, board: Board) {
  if (board.arrows.some((a) => a.from === parent.id)) return false
  let id = parent.id
  let y = parent.position.y
  for (let i = 0; i < 3; i++) {
    const incoming = board.arrows.filter((a) => a.to === id)
    const previous = board.blocks.find((b) => b.id === incoming[0]?.from)
    if (
      incoming.length !== 1 ||
      !previous ||
      previous.x !== parent.position.x ||
      previous.y >= y ||
      board.arrows.some((a) => a.from === previous.id && a.to !== id)
    )
      return false
    id = previous.id
    y = previous.y
  }
  return true
}

// The measured pass already includes every live reservation across all
// possible prompt heights. Synthesizing default cards again double-books slots.
function occupiedSpace(nodes: Placed[], runs: Run[], measured?: Rect[]) {
  return measured
    ? { nodes: measured.map((box) => ({ position: box, measured: box })), runs: [] }
    : { nodes, runs }
}

export function replyPosition(
  parent: CanvasNode,
  nodes: Placed[],
  board: Board,
  measured?: Rect[],
  size = metrics(),
): XYPosition {
  const space = occupiedSpace(nodes, board.runs, measured)
  if (endsColumn(parent, board)) {
    const next = slotPosition(parent, 1, size)
    // Reply can sit beside the last answer. An editor's Tab shortcut
    // promises a block below, so keep that row for a user-authored parent.
    if (parent.type === 'block' && parent.data.block.author === 'ai') {
      next.y = parent.position.y
      // A widened answer reaches past the next column. Clear its real edge.
      const width = parent.measured?.width ?? size.width
      next.x = Math.max(next.x, parent.position.x + width + size.columnGap)
    }
    if (!occupiedRow(parent, space.nodes, space.runs, size)(next, size.cardHeight)) return next
  }
  return slotPosition(parent, freeSlot(parent, space.nodes, space.runs, 'tab', size), size)
}

// Repeated Tab may leave the viewport. Reveal the new editor and its hints
// in the same undo step as its insertion, without recentering the board.
export function reveal(
  canvas: HTMLElement,
  point: XYPosition,
  view: Board['view'],
  width = metrics().width,
) {
  const { height, rowGap } = metrics()
  const { zoom } = view
  function offset(origin: number, size: number, limit: number) {
    return Math.max(-origin, Math.min(0, limit - origin - size * zoom))
  }
  return {
    x: view.x + offset(point.x * zoom + view.x, width, canvas.clientWidth),
    y: view.y + offset(point.y * zoom + view.y, height + rowGap, canvas.clientHeight),
    zoom,
  }
}
