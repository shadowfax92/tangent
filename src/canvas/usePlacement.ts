/** Correlate an interactive layout pass with the gesture that requested it.
 * Durable answer receipts have their own queue and must never be cancelled here. */
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { AgentSettings } from '../agents'
import type { Board } from '../board-document'
import { indexPaths, orderedBlocks } from '../board-document/path'
import type { Launch } from './useRuns'
import type { Point } from './arrange'
import type { CanvasNode } from './BlockNode'

/** Only visible origins can request an editor or a reservation. A retry
 * remembers its failed run independently of which prompt is selected. */
type Intent = { id: string } & (
  | { kind: 'reply' }
  | { kind: 'drop'; drop: Point }
  | ({ kind: 'run' } & Launch)
)

type Context = {
  board: Board
  folder: string
  blocks: Set<string>
  arrows: Set<string>
  preferences?: AgentSettings
}

// Equal ordered inputs alone do not prove the same continuation. Preserve
// parent relationships too, but allow camera, placement and unrelated receipts.
function launchInputs(intent: Intent, { board, preferences }: Context) {
  if (intent.kind !== 'run') return
  const graph = indexPaths(board)
  if (!preferences || graph.get(intent.id)?.block.author !== 'user') return
  if (
    intent.retry &&
    !board.runs.some(
      (r) => r.id === intent.retry && r.status === 'failed' && r.blockId === intent.id,
    )
  )
    return
  const path = orderedBlocks(graph, intent.id).map(({ id, rev }) => [
    id,
    rev,
    graph.get(id)?.parents.map(({ vertex, part, via }) => [vertex.block.id, part, via]),
  ])
  return JSON.stringify([
    path,
    board.instructionsRev,
    board.instructions,
    board.workdir,
    intent.choices.map((agent) => preferences.choices[agent]),
  ])
}

// Selection sets are replaced on every selection gesture. Keep their
// identities so selecting away and back cannot revive an old request.
type Request = { intent: Intent; context: Context; inputs?: string }

export function usePlacement(
  context: Context,
  nodes: CanvasNode[],
  disabled: boolean,
  notice: (text: string) => void,
) {
  const [request, setRequest] = useState<Request>()
  const active = useRef<Request | undefined>(undefined)
  const cancel = useCallback(() => {
    active.current = undefined
    setRequest(undefined)
  }, [])
  const begin = useCallback(
    (intent: Intent) => {
      const next = { intent, context, inputs: launchInputs(intent, context) }
      active.current = next
      setRequest(next)
    },
    [context],
  )

  const stale =
    request &&
    (disabled ||
      context.folder !== request.context.folder ||
      context.blocks !== request.context.blocks ||
      context.arrows !== request.context.arrows ||
      !nodes.some((node) => node.id === request.intent.id))
  const changed =
    request?.intent.kind === 'run' &&
    (!request.inputs || launchInputs(request.intent, context) !== request.inputs)
  useLayoutEffect(() => {
    if (!request || active.current !== request || !(stale || changed)) return
    cancel()
    if (changed && !disabled) notice('Run inputs changed. Try again.')
  }, [request, stale, changed, cancel, disabled, notice])
  // Claim synchronously, before creating a child or handing off to main.
  // React state alone cannot invalidate another already queued callback.
  function claim() {
    if (!request || stale || changed || request !== active.current) return false
    cancel()
    return true
  }
  return { intent: stale || changed ? undefined : request?.intent, begin, cancel, claim }
}
