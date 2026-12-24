/** Group membership and labels belong to the document. No projected card or arrow is saved. */
import { arrowIds, checkGraph, contextArrows } from './graph'
import type { Arrow, Block, Board, Group, Run } from './format'

export function blockLabel(block: Block) {
  return (
    block.title?.trim() ||
    block.text.trim().split(/\r?\n/, 1)[0] ||
    block.files[0]?.name ||
    'Untitled'
  )
}

export function checkGroups({ blocks, groups }: Pick<Board, 'blocks' | 'groups'>) {
  const available = new Set(blocks.map((block) => block.id))
  const ids = new Set<string>()
  for (const group of groups) {
    if (!group.id || ids.has(group.id)) throw new Error('Invalid or duplicate group id.')
    ids.add(group.id)
    for (const id of group.blockIds) {
      if (!available.delete(id)) throw new Error(`Missing or already grouped block ${id}.`)
    }
  }
}

export type GroupCommand =
  | { type: 'group'; id: string; blockIds: string[] }
  | { type: 'setGroup'; id: string; title?: string; collapsed?: boolean }
  | { type: 'ungroup'; id: string }
  | { type: 'restoreGroups'; groups: Group[]; arrows: Arrow[] }

// An inherited target must not already feed any new member, even indirectly
// through another group. Compute the shared exclusion set once per regroup.
function upstream(board: Board, members: string[]) {
  const parents = new Map<string, string[]>()
  for (const { from, to } of contextArrows(board)) {
    const list = parents.get(to)
    if (list) list.push(from)
    else parents.set(to, [from])
  }
  const seen = new Set(members)
  for (const id of seen) {
    for (const parent of parents.get(id) ?? []) seen.add(parent)
  }
  return seen
}

/** Preserve paths when dissolving or splitting a group. A whole group can
 * transfer an arrow to the replacement, including its new members, unless
 * that would introduce a cycle. Both decisions use the original graph. */
function regroup(board: Board, selected: Set<string>, replacement?: Group) {
  const groups: Group[] = []
  const arrows = board.arrows.slice()
  const taken = arrowIds(board)
  const absorbed: Group[] = []
  let dissolved = false
  let excluded: Set<string> | undefined
  for (const group of board.groups) {
    const remaining = group.blockIds.filter((id) => !selected.has(id))
    if (remaining.length === group.blockIds.length) {
      groups.push(group)
      continue
    }
    if (replacement && group.collapsed)
      throw new Error('Expand the group before regrouping its blocks.')
    if (remaining.length) groups.push({ ...group, blockIds: remaining })
    else absorbed.push(group)
    if (!group.arrows) continue

    // Every other leaver still has a path to a sink or a remaining member.
    const members = new Set(group.blockIds)
    const sinks = new Set(group.blockIds.filter((id) => selected.has(id)))
    for (const { from, to } of board.arrows) if (members.has(to)) sinks.delete(from)
    for (const link of group.arrows) {
      if (replacement && !remaining.length) {
        excluded ??= upstream(board, replacement.blockIds)
        if (!excluded.has(link.to)) {
          replacement.arrows ??= []
          if (!replacement.arrows.some((a) => a.to === link.to)) replacement.arrows.push(link)
          continue
        }
      }
      // Even if an existing path already covers every leaver, the new
      // group did not inherit this link. Tell the gesture owner explicitly.
      dissolved = true
      for (const from of sinks) {
        if (board.arrows.some((a) => a.from === from && a.to === link.to)) continue
        let id = `${link.id}:${from}`
        while (taken.has(id)) id += ':'
        taken.add(id)
        arrows.push({ id, from, to: link.to })
      }
    }
  }
  if (replacement) {
    if (absorbed.length === 1 && absorbed[0]) replacement.title = absorbed[0].title
    groups.push(replacement)
  }
  return { groups, arrows, dissolved }
}

export function applyGroup(board: Board, command: GroupCommand) {
  let groups: Group[]
  let dissolved = false
  let arrows = board.arrows
  if (command.type === 'restoreGroups') {
    groups = command.groups
    arrows = command.arrows
  } else if (command.type === 'group') {
    const { id, blockIds } = command
    const selected = new Set(blockIds)
    if (selected.size < 2) throw new Error('Select at least two blocks.')
    const top = board.blocks
      .filter((block) => selected.has(block.id))
      .sort((a, b) => a.y - b.y || a.x - b.x)[0]
    if (!top) throw new Error('Missing group members.')
    ;({ groups, arrows, dissolved } = regroup(board, selected, {
      id,
      blockIds,
      title: blockLabel(top),
      collapsed: true,
    }))
  } else {
    const index = board.groups.findIndex((group) => group.id === command.id)
    const group = board.groups[index]
    if (!group) throw new Error(`Missing group ${command.id}.`)
    if (command.type === 'ungroup') {
      ;({ groups, arrows } = regroup(board, new Set(group.blockIds)))
      if (!group.blockIds.length) groups.splice(index, 1)
    } else {
      const title = command.title?.trim() || group.title
      const collapsed = command.collapsed ?? group.collapsed
      if (title === group.title && collapsed === group.collapsed) return { board, undo: command }
      groups = board.groups.slice()
      groups[index] = { ...group, title, collapsed }
    }
  }
  const updated = { ...board, groups, arrows }
  checkGroups(updated)
  checkGraph(updated)
  // Redo applies the inverse of this inverse. Restore both lists together
  // or a replay can silently lose the ordinary arrows created on dissolution.
  const undo: GroupCommand = { type: 'restoreGroups', groups: board.groups, arrows: board.arrows }
  return { board: updated, undo, dissolved }
}

/** Count a run once even if both its prompt and several outputs are in the group.
 * A shared upstream input alone does not make the run part of this branch. */
export function groupStatus({ blocks, runs }: Pick<Board, 'blocks' | 'runs'>, group: Group) {
  const members = new Set(group.blockIds)
  const authors = new Set(blocks.filter((b) => members.has(b.id)).map((b) => b.runId))
  const counts: Record<Run['status'], number> = { done: 0, running: 0, failed: 0, cancelled: 0 }
  for (const run of runs) {
    if (
      members.has(run.blockId) ||
      authors.has(run.id) ||
      run.outputs.some((o) => members.has(o.blockId))
    )
      counts[run.status]++
  }
  const parts = [`${members.size} ${members.size === 1 ? 'block' : 'blocks'}`]
  if (counts.done && !counts.running && !counts.failed && !counts.cancelled) parts.push('all done')
  else {
    for (const [state, count] of Object.entries(counts)) {
      if (count) parts.push(`${count} ${state}`)
    }
  }
  return parts.join(' · ')
}
