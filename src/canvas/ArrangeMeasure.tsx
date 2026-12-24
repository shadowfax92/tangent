/** Auto arrange, Tab and arriving answers share an unscaled measurement pass.
 * React Flow may never have mounted distant blocks or the contents of a group. */
import { useMemo } from 'react'
import type { Block, Board, RunResult } from '../board-document'
import { useLayoutMeasurement } from './useLayoutMeasurement'
import { arrange, type Rect } from './arrange'
import { hiddenObstacles, type LayoutMetrics, placeAnswer, previewAnswer } from './answerLayout'
import { BlockView, type BlockFlowNode } from './BlockNode'
import type { Sizes } from './drawing'
import type { BoardHistory } from './history'
import { expandedHeight, hasRunCard, metrics } from './placement'
import { RunCardBody } from './RunControls'

/** The click captures a board snapshot and real block IDs (empty for the
 * whole board). Only that same snapshot may accept the async result. */
export type ArrangeRequest = { board: Board; ids: Set<string> }
type Context = {
  blockData: (block: Block) => BlockFlowNode['data']
  sizes: Sizes
  history: BoardHistory
}

type Measurements = LayoutMetrics & {
  viewport: { width: number; height: number }
}

function BoardMeasure({
  board,
  blockData,
  sizes,
  measured,
  failed,
}: Pick<Context, 'blockData' | 'sizes'> & {
  board: Pick<Board, 'blocks' | 'runs'>
  measured: (result: Measurements) => void
  failed: () => void
}) {
  const runs = useMemo(() => board.runs.filter(hasRunCard), [board.runs])
  const { root, blockProps } = useLayoutMeasurement((element) => {
    const theme = getComputedStyle(document.documentElement)
    const compact = Number.parseFloat(theme.getPropertyValue('--compact-answer'))
    const dimensions: Measurements['dimensions'] = new Map()
    const runHeights = new Map<string, number>()
    // Keep the two render passes below in document order, one direct
    // child per block, followed by one per reserved run. Their indexes
    // correlate measurements to IDs even when a run and a block share a name.
    for (const [index, block] of board.blocks.entries()) {
      const node = element.children[index] as HTMLElement
      // Keep the prompt's actual anchor separate from the envelope that
      // must clear both a two-line overview label and More's full Markdown.
      // Overview keeps the last detail anchor even after an edit. It can
      // be shorter than both the launch height and this fresh measurement.
      const cached = sizes.get(block.id)?.fullHeight
      const detail = expandedHeight(node)
      dimensions.set(block.id, {
        width: node.offsetWidth,
        height: Math.max(compact, detail, cached ?? 0),
        detail,
        visible: node.offsetHeight,
        cached,
      })
    }
    for (const [index, run] of runs.entries()) {
      const card = element.children[board.blocks.length + index] as HTMLElement
      runHeights.set(run.id, card.offsetHeight)
    }
    measured({
      spacing: metrics(),
      dimensions,
      runHeights,
      viewport: { width: element.clientWidth, height: element.clientHeight },
    })
  }, failed)
  return (
    <div ref={root} className="answer-stack" aria-hidden="true" inert>
      {board.blocks.map((block) => (
        <BlockView key={block.id} {...blockData(block)} compact={false} {...blockProps} />
      ))}
      {runs.map((run) => (
        <RunCardBody key={run.id} run={run} />
      ))}
    </div>
  )
}

/** Interactive requests share the complete board pass with durable
 * receipts. The caller alone decides whether the intent is still current. */
export function PlacementMeasure({
  board,
  source,
  blockData,
  sizes,
  measured,
  failed,
}: Pick<Context, 'blockData' | 'sizes'> & {
  board: Board
  source: Parameters<typeof hiddenObstacles>[2]
  measured: (obstacles: Rect[], height?: number) => void
  failed: () => void
}) {
  return (
    <BoardMeasure
      board={board}
      blockData={blockData}
      sizes={sizes}
      measured={(layout) =>
        measured(
          hiddenObstacles(board, layout, source),
          source.block ? layout.dimensions.get(source.block)?.detail : undefined,
        )
      }
      failed={failed}
    />
  )
}

export function ArrangeMeasure({
  request,
  blockData,
  sizes,
  history,
  finish,
}: Context & {
  request: ArrangeRequest
  finish: (notice?: string) => void
}) {
  const { board, ids } = request
  return (
    <BoardMeasure
      board={board}
      blockData={blockData}
      sizes={sizes}
      measured={({ dimensions, spacing, runHeights, viewport }) => {
        if (history.current !== board) {
          finish('Board changed. Try Auto arrange again.')
          return
        }
        const commands = arrange(board, ids, dimensions, spacing, runHeights, viewport)
        history.dispatch({ type: 'batch', commands })
        finish(
          ids.size && !commands.length
            ? 'Select the entire group to make room for all its blocks.'
            : undefined,
        )
      }}
      failed={() => finish('Unable to arrange this board.')}
    />
  )
}

/** Render the prospective answer alongside all the current obstacles.
 * The drawing still sees a running card until this measurement commits. */
export function AnswerMeasure({
  board,
  result,
  history,
  blockData,
  sizes,
}: Context & {
  board: Board
  result: Extract<RunResult, { type: 'done' }>
}) {
  const answer = useMemo(() => previewAnswer(board, result), [board, result])
  function land(layout: LayoutMetrics) {
    // A drag, deletion or another receipt invalidates the obstacles. The
    // outstanding event survives to measure again on the next render.
    if (history.current !== board) return
    const position = placeAnswer(answer, layout)
    history.dispatch({ type: 'finishRun', result, position })
  }
  return (
    <BoardMeasure
      board={answer.preview}
      sizes={sizes}
      blockData={(block) => {
        const data = blockData(block)
        return block.runId === answer.run.id
          ? {
              ...data,
              run: answer.run,
              child: answer.childIds.has(block.id),
              stacked: answer.cards.length > 1,
            }
          : data
      }}
      measured={land}
      failed={() => land({ dimensions: new Map(), runHeights: new Map(), spacing: metrics() })}
    />
  )
}
