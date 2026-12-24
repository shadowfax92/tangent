/** Project memberships into cards and outlines. Card and frame IDs never enter the document. */
import { type Node, type NodeProps, useEdgesStore, useShallow, ViewportPortal } from '@xyflow/react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { Block, Board, Command, Group } from '../board-document'
import { groupStatus } from '../board-document/groups'
import { ArrowHandles } from './Arrows'
import type { BoardHistory } from './history'
import { activityFor, activityLabel, type Branches, type Activity } from './branches'
import { shortcuts } from './keys'

type Bounds = { x: number; y: number; width: number; height: number }
type DrawnGroup = { group: Group; bounds: Bounds }

/** Passive endpoint for the outline of an expanded group with outgoing links. */
export type FrameNode = Node<{ group: Group }, 'frame'>

export type CardNode = Node<
  {
    group: Group
    status: string
    label: string
    activity: Activity
    unread: boolean
    history: BoardHistory
    compact: boolean
    widthFor: (compact: boolean) => number
  },
  'card'
> & { memberBounds: Bounds }

export function boundsOf(boxes: Bounds[]): Bounds {
  const x = Math.min(...boxes.map((box) => box.x))
  const y = Math.min(...boxes.map((box) => box.y))
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  }
}

export function drawGroups(
  board: Pick<Board, 'blocks' | 'groups' | 'runs'>,
  size: (block: Block) => Pick<Bounds, 'width' | 'height'>,
  branches?: Branches,
) {
  const byId = new Map(board.blocks.map((block) => [block.id, block]))
  // v1 has independent block/group namespaces. Use a distinct prefix for
  // every card, including one the user is just about to create and select.
  function projectionPrefix(prefix: string) {
    while (board.blocks.some((block) => block.id.startsWith(prefix))) prefix += ':'
    return prefix
  }
  const prefix = projectionPrefix('group:')
  const cardId = (id: string) => prefix + id
  const framePrefix = projectionPrefix('frame:')
  const frames = new Map<string, DrawnGroup>()
  const memberToCard = new Map<string, string>()
  const cards = new Map<
    string,
    DrawnGroup & { status: string; label: string; unread: boolean; activity: Activity }
  >()
  const outlines: DrawnGroup[] = []
  for (const group of board.groups) {
    const members = group.blockIds.flatMap((id) => byId.get(id) ?? [])
    const reached = branches ? members.filter((b) => branches.reached.has(b.id)) : members
    if (!reached.length) continue
    // A card moves the entire group and keeps its full anchor. Only the
    // expanded outline and frame contract when a member loses its last route.
    const shown = group.collapsed ? members : reached
    const bounds = boundsOf(shown.map((block) => ({ x: block.x, y: block.y, ...size(block) })))
    if (!group.collapsed) {
      outlines.push({ group, bounds })
      if (group.arrows) frames.set(framePrefix + group.id, { group, bounds })
      continue
    }
    const id = cardId(group.id)
    const concealedBlockIds = new Set(group.blockIds)
    for (const block of reached) {
      memberToCard.set(block.id, id)
      for (const child of branches?.controls.get(block.id)?.hidden ?? [])
        concealedBlockIds.add(child)
    }
    const activity = activityFor(board, concealedBlockIds)
    const absent = members.length - reached.length
    const extra = concealedBlockIds.size - members.length
    const detail = [
      absent && `${absent} folded away`,
      extra && `${extra} downstream hidden`,
    ].filter(Boolean)
    const status = [groupStatus(board, group), ...detail].join(' · ')
    const label = [
      `${group.title}. ${status}. Move or delete affects all members.`,
      activityLabel(activity),
    ]
      .filter(Boolean)
      .join(' ')
    cards.set(id, {
      group,
      bounds,
      activity,
      status,
      label,
      unread: activity.some((item) => item.kind === 'unread'),
    })
  }

  // Drag positions are absolute. Recompute the translation against the document
  // snapshot that supplied this frame, including after an intermediate drag save.
  function moves({ id, position }: { id: string; position: { x: number; y: number } }): Command[] {
    const card = cards.get(id)
    if (!card) return [{ type: 'move', id, ...position }]
    const dx = position.x - card.bounds.x
    const dy = position.y - card.bounds.y
    return card.group.blockIds.flatMap((id) => {
      const member = byId.get(id)
      return member ? [{ type: 'move' as const, id, x: member.x + dx, y: member.y + dy }] : []
    })
  }
  return { cardId, cards, outlines, frames, memberToCard, moves }
}

type GroupProps = { group: Group; history: BoardHistory }

function GroupTitle({ group, history }: GroupProps) {
  const [renaming, setRenaming] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (renaming) input.current?.select()
  }, [renaming])
  return renaming ? (
    <input
      className="nodrag nopan"
      aria-label="Group title"
      ref={input}
      defaultValue={group.title}
      onBlur={(event) => {
        history.dispatch({ type: 'setGroup', id: group.id, title: event.currentTarget.value })
        setRenaming(false)
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') event.currentTarget.value = group.title
        if (event.key === 'Escape' || event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    />
  ) : (
    <div className="group-title">
      <strong title={group.title}>{group.title}</strong>
      <button
        type="button"
        className="rename-group nodrag nopan"
        aria-label="Rename group"
        title="Rename group"
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          setRenaming(true)
        }}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="m3 10 8-8 3 3-8 8-4 1zM9 4l3 3" />
        </svg>
      </button>
    </div>
  )
}

// Only node components have React Flow context. FitMeasure also renders
// CardView in isolation. Subscribe to just the sides and lighting of this
// group's arrows, so a moving edge elsewhere cannot invalidate every card.
function useTails(group: Group) {
  return useEdgesStore(
    useShallow(({ edgeLookup }) => {
      const result = new Map<string, boolean>()
      for (const link of group.arrows ?? []) {
        const edge = edgeLookup.get(link.id)
        const side = edge?.sourceHandle
        if (side) result.set(side, !!(result.get(side) || edge.selected || edge.data?.lit))
      }
      return result
    }),
  )
}

export function GroupFrame({ data }: NodeProps<FrameNode>) {
  return <ArrowHandles mode="frame" tails={useTails(data.group)} />
}

export function GroupCard({ data }: NodeProps<CardNode>) {
  return <CardView data={data} compact={data.compact} tails={useTails(data.group)} />
}

/** Measure just the visible card when fitting, never its hidden members. */
export function CardView({
  data,
  compact,
  measuring,
  tails,
}: {
  data: CardNode['data']
  compact: boolean
  measuring?: boolean
  tails?: ReadonlyMap<string, boolean>
}) {
  const { group, history, status, label } = data
  return (
    <div
      className="group-card"
      data-compact={compact}
      title={label}
      style={measuring ? { width: data.widthFor(compact), flex: 'none' } : undefined}
    >
      <button
        type="button"
        className="expand-group nodrag nopan"
        aria-label="Expand group"
        aria-description={label}
        onClick={() => history.dispatch({ type: 'setGroup', id: group.id, collapsed: false })}
      >
        <svg aria-hidden="true" viewBox="0 0 12 12">
          <path d="M4.5 2.5 8 6l-3.5 3.5" />
        </svg>
      </button>
      <div>
        <GroupTitle group={group} history={history} />
        {!compact && <span className="group-status">{status}</span>}
      </div>
      {compact && <span className="group-status">{group.blockIds.length}</span>}
      {data.activity[0] && data.activity[0].kind !== 'unread' && (
        <span
          role="img"
          className="branch-activity"
          data-kind={data.activity[0].kind}
          aria-label={activityLabel(data.activity)}
        >
          {data.activity[0].kind === 'failed' ? '!' : '…'}
        </span>
      )}
      {data.unread && <span className="unread" role="img" aria-label="Unread" />}
      {!measuring && <ArrowHandles mode="card" tails={tails} />}
    </div>
  )
}

/** Outlines have no graph identity or hit area. The header alone accepts clicks,
 * so drawing a selection through an expanded branch still reaches the pane. */
export function GroupOutlines({
  outlines,
  history,
}: {
  outlines: DrawnGroup[]
  history: BoardHistory
}) {
  return (
    <ViewportPortal>
      {outlines.map(({ group, bounds: { x, y, width, height } }) => (
        <div key={group.id} className="group-outline" style={{ left: x, top: y, width, height }}>
          <div className="group-header nopan nodrag">
            <GroupTitle group={group} history={history} />
            <button
              type="button"
              onClick={() => history.dispatch({ type: 'setGroup', id: group.id, collapsed: true })}
            >
              Collapse
            </button>
            <button
              type="button"
              onClick={() => history.dispatch({ type: 'ungroup', id: group.id })}
            >
              Ungroup
            </button>
          </div>
        </div>
      ))}
    </ViewportPortal>
  )
}

/** Anchor the action to the selection, clamping it into the canvas for large selections. */
export function CollapseAction({
  bounds,
  count,
  view,
  collapse,
}: {
  bounds: Bounds
  count: number
  view: Board['view']
  collapse: () => void
}) {
  const { x, y, zoom } = view
  return (
    <>
      <div
        className="selection-outline"
        style={{
          left: bounds.x * zoom + x,
          top: bounds.y * zoom + y,
          width: bounds.width * zoom,
          height: bounds.height * zoom,
        }}
      />
      <div
        className="collapse-action"
        style={{
          left: `clamp(var(--space-4), ${bounds.x * zoom + x}px - var(--space-6), 100% - var(--collapse-width) - var(--space-4))`,
          top: `clamp(var(--space-4), ${(bounds.y + bounds.height) * zoom + y}px + var(--collapse-offset), 100% - var(--collapse-clearance))`,
        }}
      >
        <span>{count} selected</span>
        <button type="button" onClick={collapse}>
          Collapse <span>{shortcuts.collapse[0]}</span>
        </button>
      </div>
    </>
  )
}
