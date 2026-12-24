/** One card's width gesture. The live width stays in this component until
 * release: a document command per pointer move would clear redo before Escape
 * could cancel. React Flow still measures the live card, so its arrows, group
 * outline and map follow the drag without anything being saved. */
import { useReactFlow, useReactFlowStoreApi } from '@xyflow/react'
import { type PointerEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { blockLabel } from '../board-document/groups'
import type { BlockFlowNode, CanvasNode } from './BlockNode'
import { cardWidth, imageOf, resized, type WidthLimits } from './cardWidth'
import type { Size } from './drawing'

const keyStep = 16

/** `boardX` is the press in board units, so a pan or zoom during the drag
 * keeps the edge under a pointer that is resting at `clientX`. `rest` is the
 * card's measurement at the press. */
type Gesture = { width: number; live: number; boardX: number; clientX: number; rest: Size }

export function useCardWidth(data: BlockFlowNode['data']): {
  /** The live width during a drag, otherwise the width the card draws at. */
  width: number
  sizing: boolean
  corners: ReactNode
} {
  const { block, limits, saveWidth, endResize, rememberSize } = data
  const { id } = block
  const flow = useReactFlow<CanvasNode>()
  const { optionsStore, viewportStore } = useReactFlowStoreApi()
  const gesture = useRef<Gesture | undefined>(undefined)
  const [live, setLive] = useState<number>()
  const sizing = live !== undefined
  const width = live ?? cardWidth(block, data, limits)
  const available = !data.compact && !imageOf(block, data)

  const follow = useCallback(() => {
    const start = gesture.current
    if (!start) return
    const { x } = flow.screenToFlowPosition({ x: start.clientX, y: 0 })
    start.live = resized(start.width, x - start.boardX, limits)
    setLive(start.live)
  }, [flow, limits])
  const cancel = useCallback(() => {
    gesture.current = undefined
    setLive(undefined)
  }, [])

  useEffect(() => {
    if (!sizing) return
    function keydown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      // Reach Escape before the canvas ends an edit or clears the selection.
      event.stopPropagation()
      event.preventDefault()
      cancel()
    }
    window.addEventListener('keydown', keydown, true)
    const unsubscribe = viewportStore.subscribe(follow)
    return () => {
      window.removeEventListener('keydown', keydown, true)
      unsubscribe()
    }
  }, [sizing, viewportStore, follow, cancel])
  // Zooming out to labels removes the corner that holds the pointer capture.
  // Labels never measure the full height, so put back the one from the press.
  useEffect(() => {
    if (available) return
    if (gesture.current) rememberSize(id, { fullHeight: gesture.current.rest.fullHeight })
    cancel()
  }, [available, cancel, id, rememberSize])
  // A card that is panned out of view or deleted in mid-drag saves nothing,
  // but its last measurement is of the live width. Outlines, arrows and
  // culling would keep using that until the card mounted again.
  useEffect(
    () => () => {
      if (gesture.current) rememberSize(id, gesture.current.rest)
    },
    [id, rememberSize],
  )

  function press(event: PointerEvent<HTMLElement>) {
    // Control-click opens the card's menu.
    if (!event.isPrimary || event.button !== 0 || event.ctrlKey) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    // This card's own editor keeps its caret. An editor elsewhere would
    // otherwise stay open while this card is selected.
    if (!data.editing && document.activeElement instanceof HTMLElement)
      document.activeElement.blur()
    // Selection also draws the card above any neighbor it grows over.
    const node = flow.getNode(id)
    if (!node?.selected) optionsStore.getState().addSelectedNodes([id])
    const { x } = flow.screenToFlowPosition({ x: event.clientX, y: 0 })
    const rest = { ...node?.measured, fullHeight: node?.fullHeight }
    gesture.current = { width, live: width, boardX: x, clientX: event.clientX, rest }
    setLive(width)
  }

  const limit = width >= limits.max ? 'max' : width <= limits.base ? 'min' : undefined
  const corner = {
    className: 'width-corner nodrag nopan',
    'data-limit': limit,
    onPointerDown: press,
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (!gesture.current) return
      gesture.current.clientX = event.clientX
      follow()
    },
    onPointerUp: () => {
      const start = gesture.current
      // Forget the gesture before saving. Releasing the pointer also loses its
      // capture, and that second event must find nothing left to cancel.
      cancel()
      if (start && start.live !== start.width) saveWidth(id, start.live)
    },
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
    // Focus stays where it was, so Tab after a drag still creates a reply.
    onMouseDown: (event: React.MouseEvent) => {
      event.stopPropagation()
      event.preventDefault()
    },
    onClick: (event: React.MouseEvent) => event.stopPropagation(),
    onDoubleClick: (event: React.MouseEvent) => event.stopPropagation(),
  }

  function keydown(event: React.KeyboardEvent) {
    // On the canvas Tab creates a reply and Space starts a pan.
    if (event.key === 'Tab' || event.key === ' ') event.stopPropagation()
    if (event.key === ' ') event.preventDefault()
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const next = keyWidth(event.key, width, limits)
    if (next === undefined) return
    event.preventDefault()
    event.stopPropagation()
    // A held key repeats into one undo step, which keyup or blur closes.
    if (next !== width) saveWidth(id, next, true)
  }

  const corners = available && (
    <>
      <div
        {...corner}
        data-corner="top"
        role="slider"
        tabIndex={0}
        aria-label={`Card width · ${blockLabel(block)}`}
        aria-valuemin={Math.min(limits.base, width)}
        aria-valuemax={limits.max}
        aria-valuenow={width}
        onKeyDown={keydown}
        onKeyUp={endResize}
        onBlur={endResize}
      >
        <CornerArc />
      </div>
      {/* The same slider for the pointer. Keyboard and screen readers need just one. */}
      <div {...corner} data-corner="bottom" aria-hidden="true">
        <CornerArc />
      </div>
    </>
  )
  return { width, sizing, corners: corners || null }
}

function keyWidth(key: string, width: number, limits: WidthLimits) {
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      return resized(width, -keyStep, limits)
    case 'ArrowRight':
    case 'ArrowUp':
      return resized(width, keyStep, limits)
    case 'Home':
      return limits.base
    case 'End':
      return limits.max
  }
}

function CornerArc() {
  return (
    <svg viewBox="0 0 14 14" aria-hidden="true">
      <path d="M1.5 1.1H6a6.9 6.9 0 0 1 6.9 6.9v4.5" />
    </svg>
  )
}
