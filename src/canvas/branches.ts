/** Visibility and navigation on real blocks, before group cards can introduce
 * cycles in the drawing. Context-only relationships have no canvas ownership. */
import type { Block, Board } from '../board-document'
import { branchOwners, layoutArrows } from '../board-document/graph'

/** Minimum number of folded ancestors that must open to reach this block.
 * A paid edge spends one opening on its parent, never on its child. */
type Vertex = {
  block: Block
  children: Map<Vertex, boolean>
  incoming: number
  cost: number
  via?: { parent: Vertex; paid: boolean }
}

/** Distinct concealed descendants of one reached owner. A shared descendant
 * can appear in several owners' sets, so group summaries take a union. */
export type Branch = { folded: boolean; hidden: ReadonlySet<string> }
/** Real reachability plus the minimal saved changes needed for an explicit visit. */
export type Branches = ReturnType<typeof projectBranches>

export function projectBranches({
  blocks,
  arrows,
  groups,
}: Pick<Board, 'blocks' | 'arrows' | 'groups'>) {
  const vertices = new Map<string, Vertex>(
    blocks.map((block) => [block.id, { block, children: new Map(), incoming: 0, cost: Infinity }]),
  )
  // Physical pairs are deduplicated by the document. A group still
  // supplies an open route when its link coincides with a folded arrow.
  // Prompt-only answer parts must never create a route on the canvas.
  const ordinary = branchOwners({ arrows })
  const groupTargets = new Map<string, Set<string>>()
  for (const group of groups) {
    if (!group.arrows?.length) continue
    const targets = new Set(group.arrows.map(({ to }) => to))
    for (const id of group.blockIds) groupTargets.set(id, targets)
  }
  for (const { from, to } of layoutArrows({ arrows, groups })) {
    const parent = vertices.get(from)
    const child = vertices.get(to)
    if (!parent || !child) continue
    child.incoming++
    parent.children.set(child, !!parent.block.folded && !groupTargets.get(from)?.has(to))
  }

  // Roots are determined before charging for folds. Processing all parents
  // first gives each merge the cheapest route without storing whole paths.
  const ready = [...vertices.values()].filter((v) => !v.incoming)
  for (const root of ready) root.cost = 0
  const reached = new Set<string>()
  for (const parent of ready) {
    if (!parent.cost) reached.add(parent.block.id)
    for (const [child, paid] of parent.children) {
      const cost = parent.cost + Number(paid)
      if (
        cost < child.cost ||
        (cost === child.cost && child.via && parent.block.id < child.via.parent.block.id)
      ) {
        child.via = { parent, paid }
        child.cost = cost
      }
      child.incoming--
      if (!child.incoming) ready.push(child)
    }
  }

  const controls = new Map<string, Branch>()
  for (const owner of ready) {
    if (owner.cost || !ordinary.has(owner.block.id)) continue
    const hidden = new Set<string>()
    if (owner.block.folded) {
      // Count across nested folds but stop at independently visible merges.
      const pending = [owner]
      for (const vertex of pending) {
        for (const child of vertex.children.keys()) {
          if (!child.cost || hidden.has(child.block.id)) continue
          hidden.add(child.block.id)
          pending.push(child)
        }
      }
    }
    controls.set(owner.block.id, { folded: !!owner.block.folded, hidden })
  }
  function openFor(id: string) {
    const open: string[] = []
    let via = vertices.get(id)?.via
    while (via) {
      if (via.paid) open.push(via.parent.block.id)
      via = via.parent.via
    }
    return open.reverse()
  }
  return { reached, controls, openFor }
}

/** A prompt can have several outstanding runs. Count each run but offer
 * just one visit per kind, in document order even across overlapping folds. */
export function activityFor(
  { blocks, runs }: Pick<Board, 'blocks' | 'runs'>,
  ids: ReadonlySet<string>,
) {
  if (!ids.size) return []
  const counts = new Map<string, { failed: number; running: number }>()
  for (const run of runs) {
    if (!ids.has(run.blockId) || (run.status !== 'failed' && run.status !== 'running')) continue
    const totals = counts.get(run.blockId) ?? { failed: 0, running: 0 }
    totals[run.status]++
    counts.set(run.blockId, totals)
  }
  const items = {
    failed: { count: 0, id: '' },
    running: { count: 0, id: '' },
    unread: { count: 0, id: '' },
  }
  for (const block of blocks) {
    if (!ids.has(block.id)) continue
    for (const kind of ['failed', 'running', 'unread'] as const) {
      const count = kind === 'unread' ? Number(!!block.unread) : (counts.get(block.id)?.[kind] ?? 0)
      if (!count) continue
      items[kind].count += count
      items[kind].id ||= block.id
    }
  }
  return Object.entries(items).flatMap(([kind, { count, id }]) =>
    count ? [{ kind, count, id }] : [],
  )
}
export type Activity = ReturnType<typeof activityFor>

export function activityLabel(activity: Activity) {
  return activity.map(({ count, kind }) => `${count} ${kind}`).join(' · ')
}
