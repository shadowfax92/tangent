/** Shared context for the canvas preview and the runner, before resolving board-relative files. */
import { partOrder } from './answerParts'
import { contextArrows, type Graph, type Pair } from './graph'
import type { Arrow, Block, Run } from './format'

export type PathMessage = {
  id: number
  type: Block['author']
  message: string
  references?: { attachments: string[] }
}

/** Message n (one-based) belongs to inputs[n - 1]. Only the latter goes in the run record. */
export type BoardPath = {
  messages: PathMessage[]
  inputs: Run['inputs']
}

/** The reverse links and creation order are shared across all queries on
 * one snapshot. Traversal state is local to each prompt. */
type Vertex = {
  block: Block
  created: number
  parents: { vertex: Vertex; part: Pair['part']; via?: string }[]
}
type Visit = {
  vertex: Vertex
  children: Visit[]
  pending: number
  order: string
}

// The board format allows offsets and arbitrary fractional seconds. Date.parse
// handles offsets but discards everything after the first three fractional digits.
function submillis(time: string) {
  return /\.\d{3}(\d+)/.exec(time)?.[1]?.replace(/0+$/, '') ?? ''
}

function latestFirst({ vertex: a, order: x }: Visit, { vertex: b, order: y }: Visit) {
  const difference = b.created - a.created
  if (difference) return difference
  if (a.block.createdAt !== b.block.createdAt) {
    const left = submillis(a.block.createdAt)
    const right = submillis(b.block.createdAt)
    if (left !== right) return left < right ? 1 : -1
  }
  if (x !== y) return x < y ? 1 : -1
  if (a.block.id === b.block.id) return 0
  return a.block.id < b.block.id ? 1 : -1
}

function messageOf({ author, title, text, files }: Block, id: number): PathMessage {
  const message = title ? (text ? `${title}\n${text}` : title) : text
  const result: PathMessage = { id, type: author, message }
  if (files.length) result.references = { attachments: files.map((file) => file.path) }
  return result
}

export function indexPaths(board: Graph) {
  const graph = new Map<string, Vertex>()
  for (const block of board.blocks) {
    graph.set(block.id, {
      block,
      created: Date.parse(block.createdAt),
      parents: [],
    })
  }
  function vertex(id: string) {
    const entry = graph.get(id)
    if (!entry) throw new Error(`Missing block ${id}.`)
    return entry
  }
  for (const { from, to, part, via } of contextArrows(board)) {
    vertex(to).parents.push({ vertex: vertex(from), part, via })
  }

  return graph
}

/** Count only parts that would disappear at this target on switching to
 * This card only. A merge can supply a part indirectly through another
 * parent. The source itself cannot have its own descendants upstream. */
export function additionalParts(graph: ReadonlyMap<string, Vertex>, arrow: Arrow) {
  const exclusive = new Set<Vertex>()
  const other = new Set<Vertex>()
  for (const { vertex, via } of graph.get(arrow.to)?.parents ?? []) {
    if (via === arrow.id) exclusive.add(vertex)
    else if (vertex.block.id !== arrow.from) other.add(vertex)
  }
  for (const vertex of other) {
    exclusive.delete(vertex)
    if (!exclusive.size) break
    for (const parent of vertex.parents) other.add(parent.vertex)
  }
  return exclusive.size
}

// Walk only the ancestors of this prompt. Iterating a Map includes new entries
// once, even when several paths lead to the same ancestor.
export function orderedBlocks(graph: ReadonlyMap<string, Vertex>, blockId: string) {
  const upstream = new Map<Vertex, Visit>()
  function visit(vertex: Vertex) {
    let entry = upstream.get(vertex)
    if (!entry) {
      entry = { vertex, children: [], pending: vertex.parents.length, order: vertex.block.id }
      upstream.set(vertex, entry)
    }
    return entry
  }
  const target = graph.get(blockId)
  if (!target) throw new Error(`Missing block ${blockId}.`)
  visit(target)
  const ready: Visit[] = []
  const expanded = new Set<string>()
  for (const entry of upstream.values()) {
    if (!entry.pending) ready.push(entry)
    for (const parent of entry.vertex.parents) {
      const input = visit(parent.vertex)
      input.children.push(entry)
      const run = input.vertex.block.runId
      if (parent.part && run) expanded.add(run)
    }
  }
  // Include the roots of sibling subtrees in the same numeric comparison.
  // Keep this local to the walk: a legacy-only path through the same run
  // must still break ties by the old IDs (".10" before ".2").
  if (expanded.size) {
    for (const entry of upstream.values()) {
      const { id, runId } = entry.vertex.block
      if (runId && expanded.has(runId)) entry.order = partOrder(id)
    }
  }

  // A newly released child competes with every other ready block immediately.
  // Keep the earliest at the end so even a wide merge needs just one initial sort.
  const ordered: Block[] = []
  ready.sort(latestFirst)
  for (let entry = ready.pop(); entry; entry = ready.pop()) {
    ordered.push(entry.vertex.block)
    const waiting = ready.length
    for (const child of entry.children) {
      child.pending--
      if (!child.pending) ready.push(child)
    }
    if (ready.length > waiting && ready.length > 1) ready.sort(latestFirst)
  }
  if (ordered.length !== upstream.size) throw new Error('That would create a loop of arrows.')
  return ordered
}

export function pathOf(board: Graph, blockId: string): BoardPath {
  return pathFrom(indexPaths(board), blockId)
}

export function pathFrom(graph: ReadonlyMap<string, Vertex>, blockId: string): BoardPath {
  const ordered = orderedBlocks(graph, blockId)
  return {
    messages: ordered.map((block, i) => messageOf(block, i + 1)),
    inputs: ordered.map(({ id, rev }) => ({ blockId: id, rev })),
  }
}
