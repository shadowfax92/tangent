/** The canvas and runner use the same graph decision. A save belongs to the whole
 * answer, while a changed-above mark compares only what led to its prompt. */
import { type RunTarget, sameChoice } from '../agents'
import type { Block, Board, Run } from './format'
import { instructionsMatch } from './instructions'
import { type BoardPath, indexPaths, orderedBlocks, pathOf } from './path'

type Graph = Pick<Board, 'blocks' | 'arrows' | 'groups' | 'runs' | 'instructionsRev'>
type FreshReason =
  | 'first run'
  | 'merge'
  | 'different agent'
  | 'edited above'
  | 'login changed'
  | 'model changed'
  | 'identity unknown'
  | 'model unknown'
  | 'board instructions changed'
export type ChangedBlock = Block | { id: string; deleted: true }

/** Only the messages travel to the prompt builder. The parent id identifies
 * a board run while forkFrom identifies its native ACP save. */
export type RunPlan = {
  messages: BoardPath['messages']
} & (
  | { start: 'fresh'; startReason: FreshReason }
  | { start: 'continued'; parentRunId: string; forkFrom: string }
)

// Report the actual addition/removal, not the first unchanged block shifted by it.
// A deleted block has only its historical id left. It must still invalidate the save.
function changedInput(graph: ReturnType<typeof indexPaths>, run: Run): ChangedBlock | undefined {
  if (!graph.has(run.blockId)) return { id: run.blockId, deleted: true }
  const current = orderedBlocks(graph, run.blockId)
  for (let i = 0; i < Math.max(current.length, run.inputs.length); i++) {
    const before = run.inputs[i]
    const after = current[i]
    if (before?.blockId === after?.id && before?.rev === after?.rev) continue
    if (before && !current.some((block) => block.id === before.blockId))
      return graph.get(before.blockId)?.block ?? { id: before.blockId, deleted: true }
    return after
  }
}

export function changedAbove(board: Graph, blockId: string) {
  const block = board.blocks.find((b) => b.id === blockId)
  if (block?.author !== 'ai' || !block.runId) return
  const run = board.runs.find((r) => r.id === block.runId)
  if (run) return changedInput(indexPaths(board), run)
}

/** Bulk form for drawing. Index once per snapshot and compare once per
 * answer, even when one run contributed many blocks. */
export function changesByRun(board: Graph, graph = indexPaths(board)) {
  const changes = new Map<string, ChangedBlock>()
  if (!board.runs.length) return changes
  const referenced = new Set(board.blocks.map((block) => block.runId))
  for (const run of board.runs) {
    if (!referenced.has(run.id)) continue
    const change = changedInput(graph, run)
    if (change) changes.set(run.id, change)
  }
  return changes
}

export function planRun(
  board: Graph,
  blockId: string,
  { agent, choice, profile, cwd }: RunTarget,
  path = pathOf(board, blockId),
): RunPlan {
  const fresh = (startReason: FreshReason): RunPlan => ({
    start: 'fresh',
    startReason,
    messages: path.messages,
  })
  const graph = indexPaths(board)

  // A merge above the previous prompt is already in its save. Only walk the
  // single-parent suffix and never skip over a nearer incompatible answer.
  let current = graph.get(blockId)
  let count = 0
  while (current?.block.author === 'user') {
    // Implicit parts belong to the same saved turn. Explicit links to
    // those parts still count as a merge. Check the entire prefix below.
    const sources = current.parents.filter((parent) => parent.part !== 'added')
    if (sources.length > 1) return fresh('merge')
    current = sources[0]?.vertex
    count++
  }
  if (!current) return fresh('first run')
  const answer = current.block
  const run = board.runs.find((r) => r.id === answer.runId)
  if (run?.status !== 'done' || !run.sessionId) return fresh('first run')
  if (run.agent !== agent || run.cwd !== cwd) return fresh('different agent')

  if (!run.choice) return fresh('identity unknown')
  if (run.profile !== profile || run.choice.login.kind !== choice.login.kind)
    return fresh('login changed')
  if (!sameChoice(run.choice, choice)) return fresh('model changed')
  // Board instructions have their own revision even if every input still matches.
  if (!instructionsMatch(board, run)) return fresh('board instructions changed')
  // The answer may have been disconnected or reparented without a text edit.
  // Require the original prompt followed only by parts of this answer. A fork
  // must never resurrect a branch no longer on the canvas path.
  const outputs = new Set(run.outputs.map((part) => part.blockId))
  const prefix = path.inputs.slice(0, -count)
  if (
    changedInput(graph, run) ||
    run.outputs.some(({ blockId, rev }) => graph.get(blockId)?.block.rev !== rev) ||
    !run.inputs.every((input, i) => input.blockId === prefix[i]?.blockId) ||
    !outputs.has(answer.id) ||
    prefix.slice(run.inputs.length).some(({ blockId }) => !outputs.has(blockId))
  )
    return fresh('edited above')

  const evidence = run.models
  if (!evidence?.session || (!choice.modelId && evidence.session.id === 'default'))
    return fresh('model unknown')
  if (
    evidence.selectionChanged ||
    evidence.multipleReports ||
    (evidence.reported && evidence.reported.id !== evidence.session.id)
  )
    return fresh('model changed')

  // All cards in a reply share one save. Repeat only the selected card before
  // the new user messages. Whole answer can put descendants after that card,
  // so match by block ID and keep the path's original numbers and attachments.
  const messages = path.messages.filter(
    (_, i) => i >= prefix.length || (run.outputs.length > 1 && prefix[i]?.blockId === answer.id),
  )
  return {
    start: 'continued',
    parentRunId: run.id,
    forkFrom: run.sessionId,
    messages,
  }
}
