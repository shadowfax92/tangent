/** A screen-sized disclosure on a live node. Layout copies and the flow
 * node's measured dimensions never include this control. */
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { blockLabel } from '../board-document/groups'
import type { Block } from '../board-document'
import type { CanvasNode } from './BlockNode'
import { type Activity, type Branch, activityLabel } from './branches'

export type Disclosure = Branch & { activity: Activity; toggle: (id: string) => void }

export function BranchButton({
  block,
  branch,
  toolbar = false,
}: {
  block: Block
  branch: Disclosure
  toolbar?: boolean
}) {
  const { folded, hidden, activity, toggle } = branch
  const press = useRef<{ x: number; y: number; cancelled: boolean } | null>(null)
  const count = hidden.size
  const label = [
    folded ? 'Unfold branch' : 'Fold branch',
    blockLabel(block),
    folded && `${count} hidden block${count === 1 ? '' : 's'}`,
    activityLabel(activity),
  ]
    .filter(Boolean)
    .join(' · ')
  const hint = folded && !count ? `${label}. All children are visible through other routes.` : label
  const kind = activity[0]?.kind
  return (
    <button
      type="button"
      className={toolbar ? 'branch-tool' : 'branch-button nodrag nopan'}
      aria-label={label}
      aria-expanded={!folded}
      title={hint}
      data-kind={kind}
      onPointerDown={(event) => {
        event.stopPropagation()
        press.current = { x: event.clientX, y: event.clientY, cancelled: event.button !== 0 }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        const start = press.current
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4)
          start.cancelled = true
      }}
      onPointerCancel={() => {
        press.current = null
      }}
      onPointerUp={(event) => {
        if (!event.currentTarget.contains(document.elementFromPoint(event.clientX, event.clientY)))
          press.current = null
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === ' ' || event.key === 'Enter' || event.key === 'Tab') {
          event.stopPropagation()
          if (event.repeat && event.key !== 'Tab') event.preventDefault()
        }
      }}
      onKeyUp={(event) => {
        if (event.key === ' ') event.stopPropagation()
      }}
      onClick={(event) => {
        event.stopPropagation()
        const start = press.current
        press.current = null
        if (event.detail && (event.detail > 1 || !start || start.cancelled)) return
        toggle(block.id)
      }}
    >
      <span aria-hidden="true" className="branch-sign">
        {folded ? '+' : '−'}
      </span>
      {folded && (
        <span aria-hidden="true" className="branch-count">
          {count}
        </span>
      )}
      {kind && (
        <span aria-hidden="true" className="branch-activity">
          {kind === 'failed' ? '!' : kind === 'running' ? '…' : '•'}
        </span>
      )}
    </button>
  )
}

// Resolve corners in one read pass when geometry changes or virtualization
// mounts new nodes. Panning between mounts only changes the shared transform.
// Promotion grows away from the node so the resting sign remains clickable.
export function useBranchLayout(
  canvas: RefObject<HTMLElement | null>,
  nodes: CanvasNode[],
  zoom: number,
) {
  useLayoutEffect(() => {
    const root = canvas.current
    const layer = root?.querySelector('.react-flow__nodes')
    if (!root || !layer || !nodes.length) return
    function layout() {
      if (!root || !layer) return
      const surface = root.getBoundingClientRect()
      const css = getComputedStyle(root)
      const px = (name: string) => Number.parseFloat(css.getPropertyValue(name))
      const full = px('--branch-size')
      const small = px('--branch-mini')
      const port = px('--space-4') * zoom
      const headers = Array.from(root.querySelectorAll('.group-header'), (el) =>
        el.getBoundingClientRect(),
      )
      const occupied = Array.from(
        root.querySelectorAll(
          '.react-flow__node:not(.react-flow__node-frame), .run-card, .run-bar, .react-flow__minimap, .branch-tools',
        ),
        (el) => el.getBoundingClientRect(),
      )
      occupied.push(...headers)
      const buttons = Array.from(
        layer.querySelectorAll<HTMLButtonElement>('.branch-button'),
        (button) => ({
          button,
          box: button.parentElement?.getBoundingClientRect(),
        }),
      )
      for (const { button, box } of buttons) {
        if (!box || button.matches(':active')) continue
        const { left, top, right, width, height } = box
        const count = button.querySelector('.branch-count')?.textContent
        const extra = count ? (count.length + 1) * small : 0
        // Test the square and the optional count independently. Keep all
        // four handles operable, especially on narrow overview images.
        // Keep the narrow selection gutter just below a group header free.
        const underHeader = headers.some(
          (r) => r.left <= left + 1 && r.right > left && top >= r.bottom && top - r.bottom < full,
        )
        const options = [
          { side: 'above', x: left + small, y: top, limit: left + width / 2 - port },
          { side: 'right', x: right - small, y: top, limit: right },
          { side: 'after', x: right, y: top + Math.min(small, height / 2 - port), limit: Infinity },
          { side: 'beside', x: left, y: top + Math.min(small, height / 2 - port), limit: left },
        ].filter((o) => !underHeader || (o.side !== 'above' && o.side !== 'beside'))
        function pick(size: number, reserveMark = false) {
          // A very narrow image against the top edge has no room above
          // either port. Put the action beyond its side handle instead.
          const beside = [
            { side: 'next', x: right + port, y: top + size, limit: Infinity },
            { side: 'previous', x: left - port, y: top + size, limit: left - port },
          ]
          for (const opt of [...options, ...beside]) {
            const forward = opt.side === 'right' || opt.side === 'after' || opt.side === 'next'
            const x = forward ? opt.x : opt.x - size
            const y = opt.y - size
            if (opt.side === 'right' && x < left + width / 2 + port) continue
            function fits(start: number, w: number) {
              if (
                start < surface.left ||
                y < surface.top ||
                start + w > surface.right ||
                y + size > surface.bottom
              )
                return false
              if (opt.side === 'above' && start + w > opt.limit) return false
              return !occupied.some(
                (r) => start < r.right && start + w > r.left && y < r.bottom && y + size > r.top,
              )
            }
            // At rest the marker sits beside the sign, inside the area
            // reserved for promotion. A tight corner needs its own clearance.
            const start = reserveMark && !forward ? x - small : x
            const span = reserveMark ? size + small : size
            if (!fits(start, span)) continue
            // Fit the sign first. Changing the count must never make the
            // second click land on a different corner or the bare pane.
            const wide =
              size === full && extra && (forward || opt.side === 'above') && fits(x, size + extra)
            const reverse =
              !wide && size === full && extra && !forward && fits(x - extra, size + extra)
            occupied.push(
              new DOMRect(
                reverse ? x - extra : start,
                y,
                wide || reverse ? size + extra : span,
                size,
              ),
            )
            return {
              side: opt.side,
              count: wide ? 'right' : reverse ? 'left' : 'none',
              marker: size === small && !reserveMark ? 'inset' : forward ? 'right' : 'left',
            }
          }
        }
        const normal = pick(full)
        const corner =
          normal ?? (button.dataset.kind ? pick(small, true) : undefined) ?? pick(small)
        button.dataset.marker = corner?.marker ?? 'inset'
        button.dataset.corner = corner?.side ?? 'blocked'
        button.dataset.tight = String(!normal)
        button.dataset.count = corner?.count ?? 'none'
      }
    }
    // Recheck only when a corner crosses a viewport edge, not on every pan.
    const clipped = new IntersectionObserver(layout, { root, threshold: [0, 1] })
    const resize = new ResizeObserver(layout)
    // Virtualization can replace the mounted set without a new drawing.
    // Retire the old targets and track newly mounted corners until the next pan.
    function observeMounted() {
      if (!root || !layer) return
      clipped.disconnect()
      resize.disconnect()
      for (const button of layer.querySelectorAll('.branch-button')) clipped.observe(button)
      for (const header of root.querySelectorAll('.group-header')) resize.observe(header)
      resize.observe(root)
      layout()
    }
    const observer = new MutationObserver(observeMounted)
    observer.observe(layer, { childList: true })
    const portal = root.querySelector('.react-flow__viewport-portal')
    if (portal) observer.observe(portal, { childList: true })
    observeMounted()
    return () => {
      observer.disconnect()
      resize.disconnect()
      clipped.disconnect()
    }
  }, [canvas, nodes, zoom])
}
