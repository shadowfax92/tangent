/** Place only new cards. Existing positions are constraints, including
 * blocks behind group cards and answers that finished earlier in this frame. */
import type { Arrow, Block, Board, Run, RunResult } from '../board-document'
import { apply } from '../board-document/commands'
import {
  groupSize,
  pack,
  type Piece,
  type Point,
  type Rect,
  type Size,
  type Spacing,
} from './arrange'
import { savedWidths } from './cardWidth'
import { boundsOf } from './Groups'
import { hasRunCard, runPosition } from './placement'

/** New answers clear the full Markdown (detail). A pending run can still
 * sit at the visible height before More or the launch height on reopen.
 * The outer height also accommodates zoomed-out labels. */
export type LayoutMetrics = {
  dimensions: Map<string, Size & { detail: number; visible?: number; cached?: number }>
  runHeights: Map<string, number>
  spacing: Spacing
}

/** finishRun appends blocks and arrows in manifest order. Derive the exact
 * content and membership from a private snapshot before measuring. Only
 * the second, positioned command is ever published through history. */
export function previewAnswer(board: Board, result: Extract<RunResult, { type: 'done' }>) {
  const preview = apply(board, {
    type: 'finishRun',
    result,
    position: Array.from({ length: result.blocks?.length ?? 1 }, () => ({ x: 0, y: 0 })),
  }).board
  const run = preview.runs.find((r) => r.id === result.runId)
  if (run?.status !== 'done') throw new Error('Missing completed answer.')
  const cards = preview.blocks.slice(board.blocks.length)
  const arrows = preview.arrows.slice(board.arrows.length)
  const childIds = new Set(arrows.filter((a) => a.from !== run.blockId).map((a) => a.to))
  return { board, preview, run, cards, arrows, childIds }
}

// A path normally consumes one rank per step. Fold long paths into rows,
// reversing alternate rows so every arrow still joins adjacent cards.
function fold(chain: Piece[], spacing: Spacing): Piece {
  const columns = Math.ceil(Math.sqrt(chain.length))
  const tail: Piece = { width: 0, height: 0, members: [] }
  let y = 0
  for (const [offset, cell] of chain.entries()) {
    const col = offset % columns
    const reverse = Math.floor(offset / columns) % 2
    if (!col && offset) y = tail.height + 2 * spacing.rowGap
    const x = (reverse ? columns - col - 1 : col) * (spacing.width + 2 * spacing.columnGap)
    tail.members.push(...cell.members.map(({ id }) => ({ id, x, y })))
    tail.width = Math.max(tail.width, x + cell.width)
    tail.height = Math.max(tail.height, y + cell.height)
  }
  return tail
}

function branch(
  prompt: string,
  cards: Block[],
  arrows: Arrow[],
  sizes: LayoutMetrics['dimensions'],
  spacing: Spacing,
) {
  const children = new Map<string, string[]>()
  for (const { from, to } of arrows) {
    const ids = children.get(from) ?? []
    ids.push(to)
    children.set(from, ids)
  }
  function piece(id: string): Piece {
    const { width, height } = sizes.get(id) ?? spacing
    return { width, height, members: [{ id, x: 0, y: 0 }] }
  }
  // A scratch prompt aligns multiple roots in the same rank. Keep each
  // branch's first card above any folded rows as the entry to its path.
  const pieces: Piece[] = [{ width: 0, height: 0, members: [{ id: prompt, x: 0, y: 0 }] }]
  const folded = new Set<string>()
  for (const { id } of cards) {
    if (folded.has(id)) continue
    pieces.push(piece(id))
    const chain: string[] = []
    let next = children.get(id)
    while (next?.length === 1 && next[0]) {
      chain.push(next[0])
      next = children.get(next[0])
    }
    // The last step can itself fork. Its children remain separate pieces
    // so Dagre starts their rank below the entire final row.
    if (chain.length < 3) continue
    pieces.push(fold(chain.map(piece), spacing))
    for (const child of chain) folded.add(child)
  }
  // Dagre traverses outgoing edges last-first. Reverse only the scratch
  // edges to read siblings left-to-right in the manifest's order.
  const packed = pack(pieces, arrows.toReversed(), spacing)
  const points = new Map(packed.members.map((p) => [p.id, p]))
  const top = points.get(cards[0]?.id ?? '')?.y ?? 0
  const center = points.get(prompt)?.x ?? 0
  return cards.map(({ id }) => {
    const point = points.get(id)
    if (!point) throw new Error('Missing answer part.')
    const { width, height } = sizes.get(id) ?? spacing
    return { x: point.x - center + spacing.width / 2, y: point.y - top, width, height }
  })
}

type Interval = { low: number; high: number }

// Obstacle edges are valid positions. Sweep past only the intervals that
// cover the current offset, leaving even an exact-fit gap available.
function clearance(intervals: Interval[]) {
  let offset = 0
  for (const { low, high } of intervals.sort((a, b) => a.low - b.low)) {
    if (low < offset && offset < high) offset = high
  }
  return offset
}

// Each overlapping pair rules out an interval of translations. Search
// left, right and down from the reservation, keeping the branch together
// and never pushing it back up through the prompt.
function clearOrigin(start: Point, cards: Rect[], fixed: Rect[], spacing: Spacing, left: number) {
  const { rowGap: dy, columnGap: dx } = spacing
  const across: Interval[] = []
  const down: Interval[] = []
  for (const box of fixed) {
    for (const card of cards) {
      const x = start.x + card.x
      const y = start.y + card.y
      const low = box.x - x - card.width - dx
      const high = box.x + box.width + dx - x
      const top = box.y - y - card.height - dy
      const bottom = box.y + box.height + dy - y
      if (top < 0 && bottom > 0) across.push({ low, high })
      if (low < 0 && high > 0) down.push({ low: top, high: bottom })
    }
  }
  const right = clearance(across)
  if (!right) return start
  const back = clearance(across.map(({ low, high }) => ({ low: -high, high: -low })))
  const shift = start.x - back >= left && back < right ? -back : right
  const drop = clearance(down)
  // Prefer the existing row unless reaching it means a long detour.
  return Math.abs(shift) <= 2 * drop
    ? { x: start.x + shift, y: start.y }
    : { x: start.x, y: start.y + drop }
}

function blockBounds(
  { blocks, runs }: Pick<Board, 'blocks' | 'runs'>,
  { dimensions, spacing }: LayoutMetrics,
) {
  const widthOf = savedWidths(runs, spacing)
  const boxes = new Map<string, Rect>()
  for (const block of blocks) {
    const size = dimensions.get(block.id)
    boxes.set(block.id, {
      x: block.x,
      y: block.y,
      width: size?.width ?? widthOf(block),
      height: size?.height ?? spacing.height,
    })
  }
  return boxes
}

// A pending card follows its prompt between clipped, expanded and launch
// heights. Both Tab and a new answer must clear that entire span.
function runBounds(
  origin: Point,
  run: Run,
  { dimensions, spacing, runHeights }: LayoutMetrics,
): Rect {
  const measured = dimensions.get(run.blockId)
  const detail = measured?.detail ?? run.promptHeight ?? spacing.height
  const launch = run.promptHeight ?? spacing.height
  const top = Math.min(measured?.visible ?? detail, measured?.cached ?? detail, detail, launch)
  const bottom = Math.max(detail, launch, measured?.cached ?? 0)
  return {
    ...runPosition(origin, run, top, spacing),
    width: spacing.width,
    height: bottom - top + (runHeights.get(run.id) ?? spacing.cardHeight),
  }
}

/** Measured placement replaces projected obstacles wholesale. A group
 * source can use gaps among its members, but its card remains occupied.
 * A connected drop must also clear its own source, unlike a child row. */
export function hiddenObstacles(
  board: Pick<Board, 'blocks' | 'groups' | 'runs'>,
  layout: LayoutMetrics,
  source: { block?: string; group?: string; retry?: string },
) {
  const boxes = blockBounds(board, layout)
  const obstacles: Rect[] = []
  for (const [id, box] of boxes) if (id !== source.block) obstacles.push(box)
  for (const group of board.groups) {
    if (!group.collapsed || !group.blockIds.length) continue
    const bounds = boundsOf(group.blockIds.flatMap((id) => boxes.get(id) ?? []))
    if (group.id !== source.group)
      obstacles.push({ ...bounds, ...groupSize(bounds, layout.spacing) })
  }
  for (const run of board.runs) {
    const origin = boxes.get(run.blockId)
    if (origin && hasRunCard(run) && run.id !== source.retry)
      obstacles.push(runBounds(origin, run, layout))
  }
  return obstacles
}

/** A drop is a preferred point. Check the measured member and pending run
 * rectangles before accepting it, using the same clearance search as answers.
 * At overview zoom a new label may be taller than a one-line editor. */
export function placeGroupChild(
  start: Point,
  fixed: Rect[],
  spacing: Spacing,
  labelHeight: number,
) {
  const child = { x: 0, y: 0, width: spacing.width, height: Math.max(labelHeight, spacing.height) }
  // Keep the exact gesture when there is space. The overview envelope
  // already includes extra clearance around a short block.
  if (
    !fixed.some(
      (box) =>
        start.x < box.x + box.width &&
        start.x + child.width > box.x &&
        start.y < box.y + box.height &&
        start.y + child.height > box.y,
    )
  )
    return start
  return clearOrigin(start, [child], fixed, spacing, -Infinity)
}

export function placeAnswer(
  { board, preview, run, cards, arrows }: ReturnType<typeof previewAnswer>,
  metrics: LayoutMetrics,
): Point[] {
  const { dimensions: sizes, spacing } = metrics
  const boxes = blockBounds(board, metrics)
  const prompt = boxes.get(run.blockId)
  if (!prompt) throw new Error('Missing answer prompt.')
  const slot = runPosition(prompt, run, sizes.get(run.blockId)?.detail, spacing)
  const layout =
    cards.length === 1
      ? [{ x: 0, y: 0, ...(sizes.get(cards[0]?.id ?? '') ?? spacing) }]
      : branch(run.blockId, cards, arrows, sizes, spacing)
  const fixed: Rect[] = []
  // The prompt already defines the row. Treat other reservations separately
  // from it so an earlier slot can fill while a later agent is still running.
  for (const [id, box] of boxes) if (id !== run.blockId) fixed.push(box)
  for (const other of board.runs) {
    if (other.id === run.id || !hasRunCard(other)) continue
    const origin = boxes.get(other.blockId)
    if (origin) fixed.push(runBounds(origin, other, metrics))
  }
  // Membership is decided by finishRun, including answers that join an
  // expanded group. Read the preview to keep layout and persistence in sync.
  const first = cards[0]
  const joining = first && preview.groups.find((group) => group.blockIds.includes(first.id))
  let left = -Infinity
  for (const group of board.groups) {
    if (!group.blockIds.length) continue
    const bounds = boundsOf(group.blockIds.flatMap((id) => boxes.get(id) ?? []))
    if (joining?.id === group.id) {
      // Keep the left edge fixed so the card stays put on collapse.
      left = bounds.x - Math.min(...layout.map((p) => p.x))
    } else fixed.push({ ...bounds, ...groupSize(bounds, spacing) })
  }
  const start = { x: Math.max(left, slot.x), y: slot.y }
  const origin = clearOrigin(start, layout, fixed, spacing, left)
  const positions = layout.map(({ x, y }) => ({ x: origin.x + x, y: origin.y + y }))
  // A parallel answer may occupy only a lower rank. Keep the single
  // head at its reserved slot when the fan below it needs to slide.
  const head = layout[0]
  if (
    head &&
    origin !== start &&
    layout.slice(1).every((p) => p.y > 0) &&
    clearOrigin(start, [head], fixed, spacing, left) === start
  )
    positions[0] = { x: start.x + head.x, y: start.y }
  return positions
}
