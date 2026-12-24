/** Translate between React Flow's handles and the document's block and group arrows. */
import {
  BaseEdge,
  type ConnectionLineComponentProps,
  type EdgeProps,
  type Edge,
  getBezierPath,
  Handle,
  Position,
} from '@xyflow/react'
import type { AnswerLink } from './AnswerScope'
import type { Arrow, Group } from '../board-document'
import type { FrameNode } from './Groups'
import type { CanvasNode } from './BlockNode'
import { isIndented } from './cardWidth'

// React Flow replaces the estimated anchors with DOM measurements on resize.
// Cards can start connections. Frames only anchor existing ones.
export function ArrowHandles({
  mode = 'block',
  tails,
}: {
  mode?: 'block' | 'card' | 'frame'
  // A key marks an occupied side. Its value says whether to highlight it.
  tails?: ReadonlyMap<string, boolean>
}) {
  return (
    <>
      {mode !== 'frame' && (
        <Handle
          id="body"
          isConnectableEnd={false}
          type="source"
          position={Position.Bottom}
          className="arrow-body"
        />
      )}
      {Object.values(Position).map((side) => (
        <Handle
          key={side}
          id={side}
          type="source"
          position={side}
          className={`arrow-dot${tails?.has(side) ? ' tail' : ''}${tails?.get(side) ? ' lit' : ''}`}
          isConnectableEnd={mode === 'block'}
          isConnectable={mode !== 'frame'}
        />
      ))}
    </>
  )
}

// React Flow's downward Bézier has both control points halfway down,
// directly below and above the anchors. Its x and y are monotone, so the
// x values at a box's top and bottom cover the entire curve inside that row.
function horizontalFraction(height: number) {
  if (height <= 0) return 0
  if (height >= 1) return 1
  let low = 0
  let high = 1
  // Bisect y(t) to subpixel precision, then evaluate x(t) at the same t.
  for (let i = 0; i < 20; i++) {
    const t = (low + high) / 2
    const y = t * (1.5 - 1.5 * t + t * t)
    if (y < height) low = t
    else high = t
  }
  const t = (low + high) / 2
  return t * t * (3 - 2 * t)
}

function bounds({ position: { x, y }, measured }: CanvasNode | FrameNode) {
  const width = measured?.width ?? 0
  const height = measured?.height ?? 0
  return {
    left: x,
    right: x + width,
    top: y,
    bottom: y + height,
    cx: x + width / 2,
    cy: y + height / 2,
  }
}

type Box = ReturnType<typeof bounds>

/** Leave and enter vertically when peers block both side handles. The two
 * horizontal turns may be at different heights on either side of a tall row. */
type RowDetour = { gutter: number; leave: number; enter: number }

function throughRows(
  source: Box,
  target: Box,
  obstacles: Box[],
  outside: number[],
  gap: number,
): RowDetour | undefined {
  const between = obstacles.filter((b) => b.top < target.top && b.bottom > source.bottom)
  const pad = Math.min(gap / 2, (target.top - source.bottom) / 4)
  // Try the outside gutters first. Expanded groups can stagger rows and
  // cut off both exits, leaving only the gaps beside intervening columns.
  const gutters = new Set(outside)
  for (const box of between) {
    gutters.add(box.left - pad)
    gutters.add(box.right + pad)
  }
  const down = between.toSorted((a, b) => a.top - b.top)
  const up = between.toSorted((a, b) => b.bottom - a.bottom)
  for (const gutter of gutters) {
    // Sweep away from each endpoint to the first clear horizontal lane.
    // A taller sibling can extend below the source into the expected gap.
    const across = (b: Box, x: number) =>
      b.left <= Math.max(x, gutter) && b.right >= Math.min(x, gutter)
    let leave = source.bottom + pad
    let enter = target.top - pad
    for (const box of down) {
      if (across(box, source.cx) && box.top <= leave && box.bottom >= leave)
        leave = box.bottom + pad
    }
    for (const box of up) {
      if (across(box, target.cx) && box.top <= enter && box.bottom >= enter) enter = box.top - pad
    }
    if (leave >= enter) continue

    // Validate all five legs. Moving a turn past a tall neighbor can put a
    // different block in the way of the vertical approach to that turn.
    const blocked = between.some((box) => {
      const covers = (x: number) => box.left <= x && x <= box.right
      return (
        (covers(source.cx) && box.top <= leave) ||
        (across(box, source.cx) && box.top <= leave && box.bottom >= leave) ||
        (covers(gutter) && box.bottom >= leave && box.top <= enter) ||
        (across(box, target.cx) && box.top <= enter && box.bottom >= enter) ||
        (covers(target.cx) && box.bottom >= enter)
      )
    })
    if (!blocked) return { gutter, leave, enter }
  }
}

// Derive the detour from the projected nodes so a group card is one
// obstacle and dragging, zooming and undo need no saved route data.
function columnDetour(source: Box, target: Box, boxes: Box[], gap: number) {
  const height = target.top - source.bottom
  if (height <= 0) return
  const xAt = (y: number) =>
    source.cx + (target.cx - source.cx) * horizontalFraction((y - source.bottom) / height)
  const blocked = boxes.some(({ left, right, top, bottom }) => {
    if (bottom <= source.bottom || top >= target.top) return false
    if (right < Math.min(source.cx, target.cx) || left > Math.max(source.cx, target.cx))
      return false
    const a = xAt(top)
    const b = xAt(bottom)
    return Math.min(a, b) <= right && Math.max(a, b) >= left
  })
  if (!blocked) return

  // A gutter past one obstruction may hit a branch in another row. Sweep
  // from each end of the span, checking all rows between the side handles.
  const spans = boxes.filter((box) => box.top <= target.cy && box.bottom >= source.cy)
  let left = Math.min(source.left, target.left) - gap / 2
  let right = Math.max(source.right, target.right) + gap / 2
  for (const span of spans.sort((a, b) => b.right - a.right)) {
    if (left >= span.left && left <= span.right) left = span.left - gap / 2
  }
  for (const span of spans.sort((a, b) => a.left - b.left)) {
    if (right >= span.left && right <= span.right) right = span.right + gap / 2
  }
  // Prefer the shorter route unless its horizontal leg would hit a peer.
  function crossesPeer(x: number, endpoint: Box) {
    return spans.some(
      (box) =>
        box !== endpoint &&
        box.top <= endpoint.cy &&
        box.bottom >= endpoint.cy &&
        box.left < Math.max(x, endpoint.cx) &&
        box.right > Math.min(x, endpoint.cx),
    )
  }
  const clear = (x: number) => !crossesPeer(x, source) && !crossesPeer(x, target)
  const center = (source.cx + target.cx) / 2
  const gutters = [left, right].sort((a, b) => Math.abs(a - center) - Math.abs(b - center))
  for (const x of gutters) {
    if (clear(x)) return { side: x === left ? Position.Left : Position.Right, x }
  }
  return throughRows(source, target, spans, gutters, gap)
}

// A non-member can sit within the dashed frame. Approach it from the
// nearest clear side instead of drawing back across the entire group.
// The top edge is last because it also carries the group header.
function insideFrame(frame: Box, target: Box, boxes: Box[], gap: number) {
  const horizontal = boxes.filter(
    (b) => b !== target && b.top <= target.cy && b.bottom >= target.cy,
  )
  const vertical = boxes.filter((b) => b !== target && b.left <= target.cx && b.right >= target.cx)
  const sides = [
    {
      side: Position.Left,
      distance: target.left - frame.left,
      blocked: horizontal.some((b) => b.right > frame.left && b.left < target.left),
    },
    {
      side: Position.Right,
      distance: frame.right - target.right,
      blocked: horizontal.some((b) => b.left < frame.right && b.right > target.right),
    },
    {
      side: Position.Bottom,
      distance: frame.bottom - target.bottom,
      blocked: vertical.some((b) => b.top < frame.bottom && b.bottom > target.bottom),
    },
    {
      side: Position.Top,
      distance: Infinity,
      blocked: vertical.some((b) => b.bottom > frame.top && b.top < target.top),
    },
  ]
  sides.sort((a, b) => a.distance - b.distance)
  const side = (sides.find((s) => !s.blocked) ?? sides[0])?.side ?? Position.Left
  if (side === Position.Left || side === Position.Right) {
    const x =
      side === Position.Left
        ? Math.min(frame.left, target.left) - gap / 2
        : Math.max(frame.right, target.right) + gap / 2
    return { side, elbow: { side, x } }
  }
  const y =
    side === Position.Top
      ? Math.min(frame.top, target.top) - gap / 2
      : Math.max(frame.bottom, target.bottom) + gap / 2
  return { side, elbow: { leave: y, enter: y, gutter: target.cx } }
}

export function arrowEdges(
  arrows: Arrow[],
  {
    nodes,
    frames,
    groups,
    memberToCard,
  }: {
    nodes: CanvasNode[]
    frames: FrameNode[]
    groups: Group[]
    memberToCard: ReadonlyMap<string, string>
  },
  selected: Set<string>,
  path: ReadonlySet<string>,
  columnGap: number,
  answerLinks: ReadonlyMap<string, AnswerLink>,
): Edge[] {
  // Share the endpoint boxes with the obstacle list. A second copy would
  // make crossesPeer count the arrow's own endpoints as obstructions.
  const byId = new Map<string, { node: CanvasNode | FrameNode; box: Box }>(
    nodes.map((node) => [node.id, { node, box: bounds(node) }]),
  )
  const obstacles = Array.from(byId.values(), ({ box }) => box)
  const heads = new Map<string, CanvasNode>()
  for (const node of nodes) {
    if (node.type !== 'block' || node.data.child || !node.data.stacked) continue
    const runId = node.data.block.runId
    if (runId && !heads.has(runId)) heads.set(runId, node)
  }
  // Frames are endpoints only. Adding them to obstacles would obstruct
  // every connection between the blocks drawn inside the outline.
  const sources = new Map<string, string>()
  for (const node of nodes) if (node.type === 'card') sources.set(node.data.group.id, node.id)
  for (const frame of frames) {
    sources.set(frame.data.group.id, frame.id)
    byId.set(frame.id, { node: frame, box: bounds(frame) })
  }
  const result: Edge[] = []
  const covered = new Map<string, Set<string>>()
  for (const group of groups) {
    if (!group.arrows) continue
    const from = sources.get(group.id)
    if (!from) continue
    const targets = new Set<string>()
    if (group.collapsed) covered.set(from, targets)
    for (const { id, to } of group.arrows) {
      const target = memberToCard.get(to) ?? to
      if (!byId.has(target) || target === from) continue
      targets.add(target)
      result.push(draw(id, from, target, path.has(to), true))
    }
  }
  // A coincident direct link reappears when the group arrow is removed
  // or the group expands. Delete always addresses just the visible record.
  for (const { id, from: origin, to: destination } of arrows) {
    const from = memberToCard.get(origin) ?? origin
    const to = memberToCard.get(destination) ?? destination
    if (!byId.has(from) || !byId.has(to) || from === to || covered.get(from)?.has(to)) continue
    result.push(draw(id, from, to, path.has(origin) && path.has(destination), false))
  }
  return result

  function draw(id: string, from: string, to: string, lit: boolean, group: boolean): Edge {
    const originNode = byId.get(from)
    const destinationNode = byId.get(to)
    const source = originNode?.node
    const target = destinationNode?.node
    // Older boards saved an explicit width for indented answers. A part
    // the owner has widened since is an ordinary card and takes no elbow.
    // A child shares the gutter down its parent's left edge. A second
    // root needs the space outside the column to get around the first root.
    let elbow: { x: number; turn?: number; side?: Position } | RowDetour | undefined
    if (
      source?.type === 'block' &&
      target?.type === 'block' &&
      isIndented(target.data.block, target.data.stacked, target.data.limits)
    ) {
      const runId = target.data.block.runId
      const head = runId && heads.get(runId)
      const bottom = source.position.y + (source.measured?.height ?? 0)
      if (
        runId === source.data.block.runId &&
        target.position.y >= bottom &&
        target.position.x > source.position.x &&
        target.position.x < source.position.x + (source.measured?.width ?? 0)
      ) {
        elbow = { x: (source.position.x + target.position.x) / 2 }
      } else if (
        head &&
        !target.data.child &&
        head.position.x === target.position.x &&
        head.position.y < target.position.y &&
        bottom < head.position.y
      ) {
        elbow = { x: target.position.x - columnGap / 2, turn: (bottom + head.position.y) / 2 }
      }
    }
    let start = Position.Bottom
    let end = Position.Top
    // Route vertically like the storyboard unless the blocks overlap in y.
    // Moving a block across its parent changes the drawing, never the direction.
    if (elbow) end = Position.Left
    else if (originNode && destinationNode) {
      const a = originNode.box
      const b = destinationNode.box
      const frame = source?.type === 'frame'
      const inside =
        frame && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
      const boxes = frame
        ? obstacles.filter(
            (box) =>
              box.left < a.left || box.right > a.right || box.top < a.top || box.bottom > a.bottom,
          )
        : obstacles
      const detour = columnDetour(a, b, boxes, columnGap)
      if (inside) {
        const route = insideFrame(a, b, obstacles, columnGap)
        start = end = route.side
        elbow = route.elbow
      } else if (detour) {
        if ('side' in detour) start = end = detour.side
        elbow = detour
      } else if (b.bottom <= a.top) {
        start = Position.Top
        end = Position.Bottom
      } else if (a.bottom > b.top) {
        start = a.left < b.left ? Position.Right : Position.Left
        end = a.left < b.left ? Position.Left : Position.Right
      }
    }
    const active = selected.has(id)
    const link = answerLinks.get(id)
    const includedParts = link?.arrow.parts && (active || lit) ? link.count : 0
    // Highlight every incoming route at a merge without adding arrows to Delete's selection.
    return {
      id,
      type: elbow ? 'answer' : 'default',
      label: includedParts ? `+${includedParts} sent` : undefined,
      data: group ? { ...elbow, group, lit } : elbow,
      source: from,
      target: to,
      sourceHandle: start,
      targetHandle: end,
      selected: active,
      className: group
        ? lit
          ? 'group-arrow on-path'
          : 'group-arrow'
        : lit
          ? 'on-path'
          : undefined,
      markerEnd: active || lit ? 'active-head' : 'arrow-head',
    }
  }
}

export function AnswerEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  markerEnd,
  data,
  label,
}: EdgeProps) {
  if (data?.gutter !== undefined) {
    const path = `M${sourceX} ${sourceY} V${data.leave} H${data.gutter} V${data.enter} H${targetX} V${targetY}`
    return (
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        label={label}
        labelX={Number(data.gutter)}
        labelY={(Number(data.leave) + Number(data.enter)) / 2}
      />
    )
  }
  const start = data?.side
    ? `M${sourceX} ${sourceY} H${data.x}`
    : data?.turn === undefined
      ? `M${data?.x} ${sourceY}`
      : `M${sourceX} ${sourceY} V${data.turn} H${data.x}`
  return (
    <BaseEdge
      id={id}
      path={`${start} V${targetY} H${targetX}`}
      markerEnd={markerEnd}
      label={label}
      labelX={Number(data?.x)}
      labelY={(Number(data?.turn ?? sourceY) + targetY) / 2}
    />
  )
}

export function ArrowHeads() {
  return (
    <svg className="arrow-heads" aria-hidden="true">
      <defs>
        {['arrow-head', 'active-head'].map((id) => (
          <marker
            key={id}
            id={id}
            viewBox="0 0 12 12"
            markerWidth="8"
            markerHeight="8"
            refX="10"
            refY="6"
            orient="auto"
          >
            <path
              d="M4 1.5 9.5 6 4 10.5"
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </marker>
        ))}
      </defs>
    </svg>
  )
}

export function ArrowPreview({
  fromNode,
  fromHandle,
  fromX,
  fromY,
  fromPosition,
  toX,
  toY,
  toPosition,
  toNode,
}: ConnectionLineComponentProps) {
  const body = fromHandle.id === 'body'
  const [path] = getBezierPath({
    sourceX: fromX,
    sourceY: body ? fromNode.position.y + (fromNode.measured.height ?? 0) : fromY,
    sourcePosition: fromPosition,
    targetX: toX,
    targetY: toY,
    targetPosition: toPosition,
  })
  return (
    <>
      <path className="react-flow__connection-path" d={path} markerEnd="url(#active-head)" />
      <foreignObject x={toNode?.position.x ?? toX} y={toY} className="drag-hint">
        <span className="drag-message">Release to connect</span>
      </foreignObject>
    </>
  )
}
