/** Translate board geometry into a temporary directed graph. Only the resulting
 * positions cross back into the document, in one reversible gesture. */
import { Graph, graphlib, layout } from '@dagrejs/dagre'
import type { Board, Command } from '../board-document'
import { layoutArrows } from '../board-document/graph'
import { boundsOf } from './Groups'
import { hasRunCard, type metrics, runPosition } from './placement'

export type Size = { width: number; height: number }
export type Point = { x: number; y: number }
export type Rect = Point & Size
export type Spacing = ReturnType<typeof metrics>
/** A block, branch or component with member coordinates relative to its top left. */
export type Piece = Size & { members: (Point & { id: string })[] }

function translate(piece: Piece, origin: Point) {
  return piece.members.map(({ id, x, y }) => ({ id, x: x + origin.x, y: y + origin.y }))
}

// Lay out each connected graph separately. Otherwise a set of unrelated
// notes occupies one very wide rank and Fit board makes every label tiny.
export function pack(
  pieces: Piece[],
  arrows: { from: string; to: string }[],
  spacing: Spacing,
): Piece {
  if (pieces.length === 1 && pieces[0]) return pieces[0]
  const column = 2 * spacing.columnGap
  // A Tab child fits between two ranks with clearance on both sides.
  const row = spacing.height + 2 * spacing.rowGap
  const graph = new Graph()
  const owners = new Map<string, string>()
  const byKey = new Map<string, Piece>()
  for (const piece of pieces) {
    const key = String(byKey.size)
    byKey.set(key, piece)
    graph.setNode(key, { width: piece.width, height: piece.height })
    for (const { id } of piece.members) owners.set(id, key)
  }
  for (const arrow of arrows) {
    const from = owners.get(arrow.from)
    const to = owners.get(arrow.to)
    if (from && to && from !== to) graph.setEdge(from, to, {})
  }
  const components: Piece[] = []
  for (const keys of graphlib.alg.components(graph)) {
    const first = byKey.get(keys[0] ?? '')
    if (keys.length === 1 && first) {
      components.push(first)
      continue
    }
    const included = new Set(keys)
    const part = graph.filterNodes((key) => included.has(key))
    part.setGraph({ rankdir: 'TB', rankalign: 'top', nodesep: column, ranksep: row })
    layout(part)
    const members = keys.flatMap((key) => {
      const piece = byKey.get(key)
      if (!piece) return []
      const { x, y }: Point = part.node(key)
      return translate(piece, { x: x - piece.width / 2, y: y - piece.height / 2 })
    })
    components.push({ width: part.graph().width, height: part.graph().height, members })
  }

  // Target a landscape overview. Keep tall threads together so shorter
  // components don't leave holes in every row.
  components.sort((a, b) => b.height - a.height)
  const area = components.reduce((sum, p) => sum + (p.width + column) * (p.height + row), 0)
  const limit = Math.max(Math.sqrt(area * 1.5), ...components.map((p) => p.width))
  const result: Piece = { width: 0, height: 0, members: [] }
  let x = 0
  let y = 0
  for (const component of components) {
    if (x + component.width > limit) {
      x = 0
      y = result.height + row
    }
    result.members.push(...translate(component, { x, y }))
    result.width = Math.max(result.width, x + component.width)
    result.height = Math.max(result.height, y + component.height)
    x += component.width + column
  }
  return result
}

/** A partly selected group is pinned by the siblings left behind. Its new
 * outline spans the moving branch and those fixed rectangles. */
type Pinned = { branch: Piece; siblings: Rect[]; start: Rect }

// Translate the entire selected graph together, even when an arrow crosses
// a group boundary. Try the original location, then nearby obstacle edges.
function freeOrigin(
  packed: Piece,
  start: Point,
  pieces: Piece[],
  pinned: Pinned[],
  fixed: Rect[],
  spacing: Spacing,
) {
  const { columnGap: dx, rowGap: dy } = spacing
  function separate(a: Rect, b: Rect) {
    return (
      a.x + a.width + dx <= b.x ||
      a.x >= b.x + b.width + dx ||
      a.y + a.height + dy <= b.y ||
      a.y >= b.y + b.height + dy
    )
  }
  const points = new Map(packed.members.map((p) => [p.id, p]))
  // A piece keeps its internal offsets when a component is packed. One
  // member is sufficient to recover its top left in the outer layout.
  function relative(piece: Piece): Rect {
    const member = piece.members[0]
    const point = member && points.get(member.id)
    if (!point) throw new Error('Missing layout member.')
    return {
      x: point.x - member.x,
      y: point.y - member.y,
      width: piece.width,
      height: piece.height,
    }
  }
  const anchors = pinned.map(({ branch, siblings, start }) => {
    const offset = relative(branch)
    return { offset, siblings, x: start.x - offset.x, y: start.y - offset.y }
  })
  const origin = anchors[0] ?? start
  const candidates: Point[] = [origin, ...anchors, start]
  for (const box of [...fixed, ...pinned.flatMap((p) => p.siblings)]) {
    candidates.push(
      { x: box.x + box.width + dx, y: origin.y },
      { x: box.x - packed.width - dx, y: origin.y },
      { x: origin.x, y: box.y + box.height + dy },
      { x: origin.x, y: box.y - packed.height - dy },
    )
  }
  const distance = (p: Point) => Math.abs(p.x - origin.x) + Math.abs(p.y - origin.y)
  const loose = pinned.length ? pieces.map(relative) : []
  return candidates
    .sort((a, b) => distance(a) - distance(b))
    .find(({ x, y }) => {
      const placed = { x, y, width: packed.width, height: packed.height }
      if (fixed.some((box) => !separate(placed, box))) return false
      if (!anchors.length) return true
      const move = (b: Rect) => ({ ...b, x: x + b.x, y: y + b.y })
      const outside = [...fixed, ...loose.map(move)]
      for (const { offset, siblings } of anchors) {
        const branch = move(offset)
        if (siblings.some((b) => !separate(branch, b))) return false
        const bounds = boundsOf([...siblings, branch])
        const outline = { ...bounds, ...groupSize(bounds, spacing) }
        if (outside.some((b) => !separate(outline, b))) return false
        outside.push(outline)
      }
      return true
    })
}

// A card is only a view of its members. Reserve both the card and the
// expanded outline, including space for its header above the first block.
export function groupSize(size: Size, spacing: Spacing) {
  return {
    width: Math.max(size.width, spacing.width),
    height: Math.max(size.height, spacing.cardHeight),
  }
}

function footprints(
  board: Board,
  sizes: ReadonlyMap<string, Size>,
  spacing: Spacing,
  runHeights: ReadonlyMap<string, number>,
) {
  const boxes = new Map<string, Rect>()
  for (const block of board.blocks) {
    const { width, height } = sizes.get(block.id) ?? spacing
    boxes.set(block.id, { x: block.x, y: block.y, width, height })
  }

  // Running and failed cards are anchored to their prompt, even when it
  // moves. Include the launch fallback for a later reopen at overview zoom.
  for (const run of board.runs) {
    if (!hasRunCard(run)) continue
    const box = boxes.get(run.blockId)
    if (!box) continue
    const height = Math.max(sizes.get(run.blockId)?.height ?? spacing.height, run.promptHeight ?? 0)
    const card = runPosition(box, run, height, spacing)
    box.width = Math.max(box.width, card.x - box.x + spacing.width)
    box.height = Math.max(
      box.height,
      card.y - box.y + (runHeights.get(run.id) ?? spacing.cardHeight),
    )
  }
  return boxes
}

/** Selected IDs are real document members, including the contents of
 * selected cards. An empty set means all blocks. No view changes are needed
 * when the user leaves neighbours in place. */
export function arrange(
  board: Board,
  selected: ReadonlySet<string>,
  sizes: ReadonlyMap<string, Size>,
  spacing: Spacing,
  runHeights: ReadonlyMap<string, number> = new Map(),
  viewport?: Size,
): Command[] {
  const links = layoutArrows(board)
  const boxes = footprints(board, sizes, spacing, runHeights)
  const fixed: Rect[] = []
  const moving: Rect[] = []
  const pieces: Piece[] = []
  const pinned: Pinned[] = []
  const commands: Command[] = []
  const grouped = new Set<string>()
  const chosen = (id: string) => !selected.size || selected.has(id)
  function piece(id: string): Piece {
    const { width, height } = boxes.get(id) ?? spacing
    return { width, height, members: [{ id, x: 0, y: 0 }] }
  }
  for (const group of board.groups) {
    const ids = group.blockIds
    if (!ids.length) continue
    for (const id of ids) grouped.add(id)
    const selectedIds = ids.filter(chosen)
    const siblings = ids.filter((id) => !chosen(id)).flatMap((id) => boxes.get(id) ?? [])
    if (!selectedIds.length) {
      const bounds = boundsOf(siblings)
      fixed.push({ ...bounds, ...groupSize(bounds, spacing) })
      continue
    }
    // A -> B -> C can become group -> B -> group. Dagre may reverse
    // edges for ranking in its scratch graph only. Saved arrows never change.
    const branch = pack(selectedIds.map(piece), links, spacing)
    const start = boundsOf(selectedIds.flatMap((id) => boxes.get(id) ?? []))
    moving.push(start)
    if (siblings.length) pinned.push({ branch, siblings, start })
    else pieces.push({ ...branch, ...groupSize(branch, spacing) })
  }
  for (const [id, box] of boxes) {
    if (grouped.has(id)) continue
    if (chosen(id)) {
      moving.push(box)
      pieces.push(piece(id))
    } else fixed.push(box)
  }
  if (!moving.length) return []
  const packed = pack([...pieces, ...pinned.map((p) => p.branch)], links, spacing)
  const origin = freeOrigin(packed, boundsOf(moving), pieces, pinned, fixed, spacing)
  if (origin) {
    for (const point of translate(packed, origin)) commands.push({ type: 'move', ...point })
    // Include framing in the same undo step. Keep the view steady when
    // working on a selection so its neighbours stay put on screen too.
    if (viewport && !fixed.length && !pinned.length) {
      const zoom = Math.max(
        0.1,
        Math.min(
          1,
          (viewport.width * 0.9) / packed.width,
          (viewport.height * 0.85) / packed.height,
        ),
      )
      const x = (viewport.width - packed.width * zoom) / 2 - origin.x * zoom
      const y =
        Math.max(spacing.rowGap, (viewport.height - packed.height * zoom) / 2) - origin.y * zoom
      commands.push({ type: 'view', view: { x, y, zoom } })
    }
  }
  return commands
}
