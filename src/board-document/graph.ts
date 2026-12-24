/** Physical arrows drive layout and visibility. Prompt paths and validation
 * also need the generated parts implied by an opted-in ordinary arrow. */
import { indexAnswerParts } from './answerParts'
import type { Board } from './format'

type Links = Pick<Board, 'arrows' | 'groups'>
/** Context needs the historical output list to check each candidate
 * against the surviving blocks and their original generated arrows. */
export type Graph = Links & Pick<Board, 'blocks' | 'runs'>
/** An added parent comes only from answer expansion. A shared one also
 * reaches the same target through an ordinary or group link. */
export type Pair = {
  from: string
  to: string
  part?: 'added' | 'shared'
  // Set only while a single expanded arrow owns this dependency.
  via?: string
}

/** A fold belongs only to a block with its own stored outgoing arrow.
 * Both the reader and reversible edits drop the flag on a new leaf. */
export function branchOwners({ arrows }: Pick<Board, 'arrows'>) {
  return new Set(arrows.map(({ from }) => from))
}

/** Both arrow kinds share the same selection and deletion namespace. */
export function arrowIds(board: Links) {
  const ids = new Set(board.arrows.map((arrow) => arrow.id))
  for (const group of board.groups) {
    for (const arrow of group.arrows ?? []) ids.add(arrow.id)
  }
  return ids
}

function* memberLinks({ groups }: Links) {
  for (const group of groups) {
    for (const { to } of group.arrows ?? []) {
      for (const from of group.blockIds) yield { from, to }
    }
  }
}

/** A direct arrow alongside a group arrow is still just one parent. Counting
 * it twice would turn an otherwise resumable conversation into a merge. */
export function layoutArrows(board: Links): Pair[] {
  if (!board.groups.some((group) => group.arrows)) return board.arrows
  const direct = new Map<string, Set<string>>()
  for (const { from, to } of board.arrows) {
    const targets = direct.get(from)
    if (targets) targets.add(to)
    else direct.set(from, new Set([to]))
  }
  const result: Pair[] = board.arrows.slice()
  for (const pair of memberLinks(board)) {
    if (!direct.get(pair.from)?.has(pair.to)) result.push(pair)
  }
  return result
}

/** Add answer dependencies only for prompt paths and cycle checks. A part
 * already linked directly or by a group retains its role as a merge parent.
 * Both kinds of part use reading order on paths through this target. */
export function contextArrows(board: Graph): Pair[] {
  const drawn = layoutArrows(board)
  if (!board.arrows.some((arrow) => arrow.parts)) return drawn
  const answers = indexAnswerParts(board)
  const pairs = new Map<string, Pair>()
  const key = (from: string, to: string) => JSON.stringify([from, to])
  for (const pair of drawn) pairs.set(key(pair.from, pair.to), pair)
  for (const arrow of board.arrows) {
    if (!arrow.parts) continue
    for (const from of answers.below(arrow.from)) {
      const id = key(from, arrow.to)
      const existing = pairs.get(id)
      if (!existing) pairs.set(id, { from, to: arrow.to, part: 'added', via: arrow.id })
      else if (!existing.part) pairs.set(id, { from, to: arrow.to, part: 'shared' })
      else if (existing.via) pairs.set(id, { from, to: arrow.to, part: 'added' })
    }
  }
  return [...pairs.values()]
}

/** Only a new canvas link may retry with narrower context on a cycle. */
export class ArrowLoop extends Error {}

/** Remove roots until the graph is empty. Any remainder implies a cycle, even in a disconnected tree. */
export function checkGraph(board: Graph) {
  const { blocks, arrows, groups } = board
  const outgoing = new Map(blocks.map((b) => [b.id, new Set<string>()]))
  const counts = new Map(blocks.map((b) => [b.id, 0]))
  const ids = new Set<string>()
  function register(id: string) {
    if (ids.has(id)) throw new Error('Duplicate arrow id.')
    ids.add(id)
  }
  for (const { id, from, to } of arrows) {
    register(id)
    const next = outgoing.get(from)
    const count = counts.get(to)
    if (!next || count === undefined) {
      throw new Error(`Arrow ${id} points to a missing block (${!next ? from : to}).`)
    }
    if (from === to) throw new Error('A block cannot point to itself.')
    if (next.has(to)) throw new Error('That arrow already exists.')
    next.add(to)
    counts.set(to, count + 1)
  }
  for (const group of groups) {
    if (!group.arrows) continue
    const members = new Set(group.blockIds)
    if (!members.size) throw new Error('A group with arrows needs a block.')
    const targets = new Set<string>()
    for (const { id, to } of group.arrows) {
      register(id)
      if (!counts.has(to)) throw new Error(`Arrow ${id} points to a missing block (${to}).`)
      if (members.has(to)) throw new Error('A group cannot point at one of its own blocks.')
      if (targets.has(to)) throw new Error('That arrow already exists.')
      targets.add(to)
    }
  }
  // Only the stored records must be distinct. Projected links may coincide.
  for (const { from, to } of contextArrows(board)) {
    const next = outgoing.get(from)
    if (!next || next.has(to)) continue
    next.add(to)
    counts.set(to, (counts.get(to) ?? 0) + 1)
  }
  const roots = blocks.filter((b) => counts.get(b.id) === 0).map((b) => b.id)
  for (const root of roots) {
    for (const child of outgoing.get(root) ?? []) {
      const left = (counts.get(child) ?? 0) - 1
      counts.set(child, left)
      if (!left) roots.push(child)
    }
  }
  if (roots.length !== blocks.length) throw new ArrowLoop('That would create a loop of arrows.')
}
