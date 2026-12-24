/** Recover the surviving structure of each answer from a board snapshot.
 * The manifest reader, recovery and the document share the same output limit. */
import type { Board } from './format'

export const maxBlocks = 12

// The runner issues dot-free IDs. The first output keeps the original v1 ID.
export function answerIds(runId: string, index: number) {
  const suffix = index ? `${runId}.${index}` : runId
  return { block: `answer-${suffix}`, arrow: `reply-${suffix}` }
}

// Sort only generated parts this path opts into. Padding preserves numeric
// sibling order under the same lexical comparison as ordinary block IDs.
export function partOrder(blockId: string) {
  const width = String(maxBlocks - 1).length
  return blockId.replace(/\.(\d+)$/, (_, index: string) => `.${index.padStart(width, '0')}`)
}

/** finishRun uses the depth-first output index for both IDs. A new arrow
 * between the same blocks (including one left by ungroup) cannot restore
 * that provenance. Undo can, because it restores the original arrow. */
export function indexAnswerParts(board: Pick<Board, 'blocks' | 'runs' | 'arrows'>) {
  const blocks = new Map(board.blocks.map((block) => [block.id, block]))
  const arrows = new Map(board.arrows.map((arrow) => [arrow.id, arrow]))
  const generated = new Set<string>()
  const children = new Map<string, string[]>()
  for (const run of board.runs) {
    if (run.status !== 'done') continue
    const earlier = new Set<string>()
    for (const [i, { blockId }] of run.outputs.slice(0, maxBlocks).entries()) {
      const ids = answerIds(run.id, i)
      const block = blocks.get(blockId)
      if (blockId !== ids.block || block?.author !== 'ai' || block.runId !== run.id) continue
      const link = arrows.get(ids.arrow)
      if (link?.to === blockId && earlier.has(link.from)) {
        generated.add(link.id)
        const list = children.get(link.from) ?? []
        list.push(blockId)
        children.set(link.from, list)
      }
      // A detached part can still supply its own intact subtree.
      earlier.add(blockId)
    }
  }

  function below(id: string): string[] {
    const parts = [...(children.get(id) ?? [])]
    for (const part of parts) parts.push(...(children.get(part) ?? []))
    return parts
  }
  return { generated, below }
}
