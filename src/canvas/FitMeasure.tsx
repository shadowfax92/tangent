/** Measure the destination presentation without moving the viewport. At overview
 * zoom React Flow knows only label sizes, and offscreen nodes may never have mounted. */
import { getViewportForBounds, useReactFlow } from '@xyflow/react'
import { type CSSProperties, useMemo, useState } from 'react'
import type { Run } from '../board-document'
import { BlockView, type CanvasNode } from './BlockNode'
import { useLayoutMeasurement } from './useLayoutMeasurement'
import { detailZoom } from './drawing'
import { boundsOf, CardView } from './Groups'
import { hasRunCard, runPosition } from './placement'
import { RunCardBody } from './RunControls'

export const zoomLimits = { minZoom: 0.1, maxZoom: 4 }

export function FitMeasure({
  nodes,
  runs,
  finish,
}: {
  nodes: CanvasNode[]
  runs?: Run[]
  finish: (notice?: string) => void
}) {
  const flow = useReactFlow()
  const [zoom, setZoom] = useState(1)
  const compact = zoom < detailZoom
  // Only whole-board fits include transient cards. Like RunControls, omit
  // them when their prompt is hidden inside a collapsed group.
  const cards = useMemo(() => {
    if (!runs) return []
    const indexes = new Map(nodes.map((node, index) => [node.id, index]))
    return runs.filter(hasRunCard).flatMap((run) => {
      const index = indexes.get(run.blockId)
      return index === undefined ? [] : [{ run, index }]
    })
  }, [nodes, runs])
  const { root, blockProps } = useLayoutMeasurement(
    (element) => {
      // The copy includes More state even for offscreen blocks. Only the
      // active editor has a height we cannot reproduce without mounting it.
      const editor = document.querySelector<HTMLElement>('.react-flow__node:has(textarea)')
      // Keep one direct child per projected node, then one per run card.
      // Skipping even a live block would shift the later measurements by one.
      const boxes = nodes.map(({ id, position }, index) => {
        const node = editor?.dataset.id === id ? editor : (element.children[index] as HTMLElement)
        return { ...position, width: node.offsetWidth, height: node.offsetHeight }
      })
      for (const [offset, { run, index }] of cards.entries()) {
        const card = element.children[nodes.length + offset] as HTMLElement
        const prompt = boxes[index]
        if (!prompt) continue
        // Overview labels never change the row reserved for an answer.
        const height = compact ? nodes[index]?.fullHeight : prompt.height
        boxes.push({
          ...runPosition(prompt, run, height),
          width: card.offsetWidth,
          height: card.offsetHeight,
        })
      }
      // Prefer detail when it fits. Once we need labels, stay below the
      // breakpoint even if the shorter labels buy back space. Their font
      // also depends on zoom, so measure again if wrapping can change.
      const view = getViewportForBounds(
        boundsOf(boxes),
        element.clientWidth,
        element.clientHeight,
        zoomLimits.minZoom,
        compact ? detailZoom - 0.01 : zoomLimits.maxZoom,
        '6%',
      )
      if (view.zoom < detailZoom && zoom !== view.zoom) {
        setZoom(view.zoom)
        return
      }
      void flow.setViewport(view)
      finish()
    },
    () => finish('Unable to fit this view.'),
  )

  return (
    <div
      ref={root}
      className="answer-stack"
      style={{ '--zoom': zoom } as CSSProperties}
      aria-hidden="true"
      inert
    >
      {nodes.map((node) =>
        node.type === 'card' ? (
          <CardView key={node.id} data={node.data} compact={compact} measuring />
        ) : (
          <BlockView key={node.id} {...node.data} compact={compact} {...blockProps} />
        ),
      )}
      {cards.map(({ run }) => (
        <RunCardBody key={run.id} run={run} overview={compact} />
      ))}
    </div>
  )
}
