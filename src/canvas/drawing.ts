/** Build the React Flow projection independently of the viewport. A pan changes
 * only the transform and which of these nodes React Flow mounts. */
import { Position } from '@xyflow/react'
import { type CSSProperties, useCallback, useMemo, useState } from 'react'
import type { Block, Board, FileRef } from '../board-document'
import { indexAnswerParts } from '../board-document/answerParts'
import { blockLabel } from '../board-document/groups'
import type { AnswerLink } from './AnswerScope'
import { additionalParts, indexPaths, pathFrom } from '../board-document/path'
import { changesByRun } from '../board-document/continuation'
import { activityFor, projectBranches } from './branches'
import { arrowEdges } from './Arrows'
import type { CanvasNode } from './BlockNode'
import { drawGroups, type FrameNode } from './Groups'
import { cardWidth, isStacked, widthLimits } from './cardWidth'
import type { BoardHistory } from './history'

export const detailZoom = 0.6

// React Flow measures the current presentation. A compact title can be much
// smaller than the Markdown that will reappear when the owner zooms in.
export type Size = { width?: number; height?: number; fullHeight?: number }
export type Sizes = Map<string, Size>

function dimensions() {
  const style = getComputedStyle(document.documentElement)
  const px = (name: string) => Number.parseFloat(style.getPropertyValue(name))
  const block = { width: px('--block-width'), height: px('--block-height') }
  const columnGap = px('--column-gap')
  return {
    inset: px('--group-inset'),
    minWidth: px('--image-min-width'),
    columnGap,
    block,
    // One object for the canvas's lifetime, so it never invalidates a memoized card.
    limits: widthLimits({ width: block.width, columnGap }),
    card: { width: px('--card-width'), height: px('--card-height') },
    labelHeight: px('--compact-answer'),
    compactCard: { width: px('--compact-card-width'), height: px('--compact-card-height') },
    map: { width: px('--map-width'), height: px('--map-height') },
  }
}

// React Flow mounts *every* node lacking handle bounds, even with viewport
// culling. Seed the four edge midpoints so distant blocks can stay unmounted.
// ResizeObserver supplies the actual text height as each block enters the view.
function geometry(measured: { width: number; height: number }) {
  const { width, height } = measured
  const handles = Object.values(Position).map((position) => ({
    id: position,
    type: 'source' as const,
    position,
    width: 0,
    height: 0,
    x: position === Position.Left ? 0 : position === Position.Right ? width : width / 2,
    y: position === Position.Top ? 0 : position === Position.Bottom ? height : height / 2,
  }))
  return {
    measured,
    handles: [
      ...handles,
      { type: 'source' as const, id: 'body', position: Position.Bottom, x: 0, y: 0, width, height },
    ],
  }
}

type DrawingInput = {
  board: Board
  expanded?: ReadonlySet<string>
  expand: (id: string) => void
  selected: Set<string>
  selectedArrows: Set<string>
  editing?: string
  measuring?: string
  sizes: Sizes
  rememberSize: (id: string, size: Size) => void
  history: BoardHistory
  finish: () => void
  panning: boolean
  folder: string
  preview: (file: FileRef) => void
  visitChange: (id: string) => void
  toggleBranch: (id: string) => void
}

export function useDrawing({
  board: { blocks, groups, arrows, runs, view },
  expanded,
  expand,
  selected,
  selectedArrows,
  editing,
  measuring,
  sizes,
  rememberSize,
  history,
  finish,
  panning,
  folder,
  preview,
  visitChange,
  toggleBranch,
}: DrawingInput) {
  const [metrics] = useState(dimensions)
  const compact = view.zoom < detailZoom
  const branches = useMemo(
    () => projectBranches({ blocks, arrows, groups }),
    [blocks, arrows, groups],
  )
  const disclosures = useMemo(
    () =>
      new Map(
        Array.from(branches.controls, ([id, branch]) => [
          id,
          {
            ...branch,
            activity: activityFor({ blocks, runs }, branch.hidden),
            toggle: toggleBranch,
          },
        ]),
      ),
    [branches, blocks, runs, toggleBranch],
  )
  const byRun = useMemo(() => new Map(runs.map((run) => [run.id, run])), [runs])
  const display = useMemo(() => {
    function blockSize(block: Block) {
      const size = sizes.get(block.id)
      const stacked = isStacked(block.runId ? byRun.get(block.runId) : undefined)
      // The viewport can start halfway down an expanded answer. A compact
      // label or the default short rectangle would cull it above the screen.
      // Reuse its detail height, or measure it once on a fresh canvas.
      const showExpanded = !compact && editing !== block.id && expanded?.has(block.id)
      const height = showExpanded ? size?.fullHeight : size?.height
      return {
        // The measurement leads the document during a width drag. Arrows,
        // outlines and the map follow the card before anything is saved.
        width:
          size?.width ??
          cardWidth(block, { stacked, editing: editing === block.id }, metrics.limits),
        height: height ?? metrics.block.height,
        measure: showExpanded && height === undefined,
      }
    }
    const projection = drawGroups({ blocks, groups, runs }, blockSize, branches)
    const concealedBlockIds = new Set(
      blocks
        .filter((b) => !branches.reached.has(b.id) || projection.memberToCard.has(b.id))
        .map((b) => b.id),
    )
    return { ...projection, blockSize, concealedBlockIds }
  }, [blocks, groups, runs, byRun, sizes, metrics, compact, editing, expanded, branches])

  // Share this unprojected document index across badges, preview and
  // changed-above checks. Visibility and selection never affect its edges.
  const graph = useMemo(
    () => indexPaths({ blocks, arrows, groups, runs }),
    [blocks, arrows, groups, runs],
  )
  const answers = useMemo(() => indexAnswerParts({ blocks, arrows, runs }), [blocks, arrows, runs])
  const answerLinks = useMemo(() => {
    const links = new Map<string, AnswerLink>()
    const sources = new Map(blocks.map((block) => [block.id, block]))
    for (const arrow of arrows) {
      if (answers.generated.has(arrow.id)) continue
      const count = arrow.parts ? additionalParts(graph, arrow) : answers.below(arrow.from).length
      const source = sources.get(arrow.from)
      // Keep an opted-in arrow editable after its last part is removed.
      if (source && (count || arrow.parts))
        links.set(arrow.id, { arrow, count, label: blockLabel(source) })
    }
    return links
  }, [blocks, arrows, answers, graph])
  // Preview a selected arrow's destination without selecting that block.
  // Delete and keyboard actions must still address the arrow alone.
  const selectedLink =
    !selected.size && selectedArrows.size === 1
      ? answerLinks.get(selectedArrows.values().next().value ?? '')
      : undefined
  // Selectable cards have no prompt. For real blocks the path always sees
  // the complete, unprojected graph, including hidden members and edges.
  const selectedId = selected.size === 1 ? selected.values().next().value : selectedLink?.arrow.to
  const path = useMemo(
    () => (selectedId && graph.has(selectedId) ? pathFrom(graph, selectedId) : undefined),
    [graph, selectedId],
  )
  const lit = useMemo(() => new Set(path?.inputs.map(({ blockId }) => blockId)), [path])
  const highlighted = useMemo(() => {
    const ids = new Set(lit)
    for (const [id, branch] of branches.controls) {
      for (const child of branch.hidden)
        if (lit.has(child)) {
          ids.add(id)
          break
        }
    }
    return ids
  }, [lit, branches])
  const changes = useMemo(
    () => changesByRun({ blocks, arrows, groups, runs }, graph),
    [blocks, arrows, groups, runs, graph],
  )
  // Only arrows within a single answer get child styling. A new reply from
  // another run is always the head of a new column.
  const children = useMemo(() => {
    const owners = new Map(blocks.map((block) => [block.id, block.runId]))
    return new Set(
      arrows
        .filter(({ from, to }) => owners.get(from) && owners.get(from) === owners.get(to))
        .map(({ to }) => to),
    )
  }, [arrows, blocks])
  // Share callbacks across blocks. Capturing an ID inside the loop would
  // invalidate every memoized content view on each unrelated keystroke.
  const files = useMemo(
    () => ({
      folder,
      preview,
      detach: (id: string, index: number) => history.dispatch({ type: 'detach', id, index }),
      resize: (id: string, width: number) =>
        history.dispatch(
          { type: 'resize', id, width: Math.max(metrics.minWidth, width) },
          `resize:${id}`,
        ),
      endResize: () => history.finish(),
      limits: metrics.limits,
      // The default width has no key, so returning to it restores the
      // original bytes. A held key shares one undo step until endResize.
      saveWidth: (id: string, width: number, held = false) =>
        history.dispatch(
          { type: 'resize', id, width: width === metrics.limits.base ? undefined : width },
          held ? `resize:${id}` : undefined,
        ),
      rememberSize,
    }),
    [folder, preview, history, metrics, rememberSize],
  )
  const edit = useCallback(
    (id: string, content: Pick<Block, 'title' | 'text'>) =>
      history.dispatch({ type: 'edit', id, ...content }, `edit:${id}`),
    [history],
  )

  // Share the full presentation with the one-shot layout measurement,
  // which also needs blocks hidden behind cards or outside the viewport.
  const blockData = useCallback(
    (block: Block) => {
      const run = block.runId ? byRun.get(block.runId) : undefined
      return {
        block,
        expanded: expanded?.has(block.id) ?? false,
        expand,
        compact: compact && block.id !== measuring,
        run,
        change: block.runId ? changes.get(block.runId) : undefined,
        visitChange,
        child: children.has(block.id),
        stacked: isStacked(run),
        editing: editing === block.id,
        finish,
        edit,
        ...files,
      }
    },
    [
      byRun,
      expanded,
      expand,
      compact,
      measuring,
      changes,
      visitChange,
      children,
      editing,
      finish,
      edit,
      files,
    ],
  )

  const nodes = useMemo(() => {
    const style: CSSProperties = { pointerEvents: panning ? 'none' : 'all' }
    const nodes: CanvasNode[] = []
    for (const block of blocks) {
      if (display.concealedBlockIds.has(block.id)) continue
      const { measure, ...size } = display.blockSize(block)
      nodes.push({
        id: block.id,
        type: 'block',
        style,
        position: { x: block.x, y: block.y },
        selected: selected.has(block.id),
        className: highlighted.has(block.id) ? 'on-path' : undefined,
        // Omitting seeded bounds lets React Flow measure an expanded answer
        // or Tab's offscreen parent without moving the viewport.
        ...(measure || block.id === measuring ? {} : geometry(size)),
        fullHeight: sizes.get(block.id)?.fullHeight,
        data: { ...blockData(block), branch: disclosures.get(block.id) },
      })
    }
    const overview = display.cards.size
      ? [
          ...nodes.map((node) => ({
            ...node.position,
            height: Math.max(metrics.labelHeight, node.measured?.height ?? 0),
          })),
          ...Array.from(display.cards.values(), ({ bounds }) => ({
            x: bounds.x,
            y: bounds.y,
            height: metrics.compactCard.height,
          })),
        ]
      : []
    for (const [id, { group, bounds, status, label, unread, activity }] of display.cards) {
      const size = sizes.get(id)
      const estimate = compact ? metrics.compactCard : metrics.card
      // A hidden answer can fan out several rows below its group title.
      // That new width isn't necessarily free beside the title itself.
      let clearance = bounds.width
      for (const neighbor of overview) {
        if (neighbor.x <= bounds.x) continue
        if (
          neighbor.y < bounds.y + metrics.compactCard.height &&
          neighbor.y + neighbor.height > bounds.y
        )
          clearance = Math.min(clearance, neighbor.x - bounds.x - metrics.columnGap)
      }
      const available = Math.max(metrics.block.width, clearance)
      const widthFor = (overview: boolean) =>
        Math.min(overview ? metrics.compactCard.width : metrics.card.width, available)
      const width = widthFor(compact)
      nodes.push({
        id,
        type: 'card',
        ariaLabel: label,
        memberBounds: bounds,
        width,
        style,
        position: { x: bounds.x, y: bounds.y },
        selected: selected.has(id),
        className: group.blockIds.some((id) => highlighted.has(id)) ? 'on-path' : undefined,
        ...geometry({
          width,
          height: size?.height ?? estimate.height,
        }),
        data: { group, status, label, unread, activity, compact, history, widthFor },
      })
    }
    return nodes
  }, [
    blocks,
    display,
    disclosures,
    selected,
    highlighted,
    compact,
    blockData,
    measuring,
    sizes,
    metrics,
    history,
    panning,
  ])
  // React Flow needs a node for an expanded outline to carry an edge,
  // including before it enters the viewport. Keep these endpoints outside
  // the selectable nodes used by Fit, layout, obstacles and run controls.
  const frames = useMemo(() => {
    const inset = metrics.inset
    return Array.from(display.frames, ([id, { group, bounds }]): FrameNode => {
      const width = bounds.width + inset * 2
      const height = bounds.height + inset * 2
      return {
        id,
        type: 'frame',
        data: { group },
        width,
        height,
        position: { x: bounds.x - inset, y: bounds.y - inset },
        ...geometry({ width, height }),
        selectable: false,
        draggable: false,
        focusable: false,
        deletable: false,
        connectable: false,
        style: { pointerEvents: 'none' },
      }
    })
  }, [display.frames, metrics])
  const flowNodes = useMemo(() => (frames.length ? [...frames, ...nodes] : nodes), [frames, nodes])
  const edges = useMemo(
    () =>
      arrowEdges(
        arrows,
        { nodes, frames, groups, memberToCard: display.memberToCard },
        selectedArrows,
        lit,
        metrics.columnGap,
        answerLinks,
      ),
    [
      arrows,
      nodes,
      selectedArrows,
      lit,
      display.memberToCard,
      metrics,
      groups,
      frames,
      answerLinks,
    ],
  )
  return {
    ...display,
    branches,
    answers,
    answerLinks,
    selectedLink,
    nodes,
    flowNodes,
    edges,
    byRun,
    path,
    compact,
    blockData,
    map: metrics.map,
    cardHeight: metrics.card.height,
    labelHeight: metrics.labelHeight,
  }
}
