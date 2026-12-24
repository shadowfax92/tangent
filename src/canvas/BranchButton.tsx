/** The branch chip on a live node, reading chevron, hidden count, activity.
 * Layout copies and the flow node's measured dimensions never include it.
 * CSS seats it on the card's top edge at normal zoom. In the overview, where
 * a card can be smaller than the chip, useBranchLayout finds it a free corner. */
import { type CSSProperties, useLayoutEffect, useRef, type RefObject } from 'react'
import { blockLabel } from '../board-document/groups'
import type { Block } from '../board-document'
import type { CanvasNode } from './BlockNode'
import { type Activity, type Branch, activityLabel } from './branches'
import { detailZoom } from './drawing'

export type Disclosure = Branch & { activity: Activity; toggle: (id: string) => void }

export function BranchButton({
  block,
  branch,
  toolbar = false,
  width,
}: {
  block: Block
  branch: Disclosure
  toolbar?: boolean
  /** The card's drawn width. CSS fits the chip between the card's top port and
   * the neighboring column from this and the number of digits. */
  width?: number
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
      style={
        width
          ? ({
              '--own-width': `${width}px`,
              '--digits': folded ? String(count).length : 0,
            } as CSSProperties)
          : undefined
      }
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
        <svg aria-hidden="true" viewBox="0 0 12 12">
          <path d="m2.5 4.5 3.5 3.5 3.5-3.5" />
        </svg>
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

/** How the chip fits its corner. `full` shows all it has and `short` leaves out
 * the number. `square` keeps the 16px target but halves the chevron and mark.
 * `mini` and `split` are 8px high. */
type Form = 'full' | 'short' | 'square' | 'mini' | 'split'

// Below the detail zoom, resolve corners in one read pass when geometry
// changes or virtualization mounts new nodes. Panning between mounts only
// changes the shared transform. Closer in, CSS alone places every chip.
export function useBranchLayout(
  canvas: RefObject<HTMLElement | null>,
  nodes: CanvasNode[],
  zoom: number,
) {
  useLayoutEffect(() => {
    const root = canvas.current
    const layer = root?.querySelector('.react-flow__nodes')
    if (!root || !layer || !nodes.length) return
    if (zoom >= detailZoom) {
      for (const button of layer.querySelectorAll<HTMLElement>('.branch-button[data-corner]')) {
        delete button.dataset.corner
        delete button.dataset.form
        delete button.dataset.tight
        button.style.removeProperty('--start')
        button.style.removeProperty('--end')
      }
      return
    }
    function layout() {
      if (!root || !layer) return
      const surface = root.getBoundingClientRect()
      const css = getComputedStyle(root)
      const px = (name: string) => Number.parseFloat(css.getPropertyValue(name))
      const full = px('--branch-size')
      const small = px('--branch-mini')
      const markSize = px('--branch-mark')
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
      function fits(x: number, y: number, width: number, height: number) {
        return (
          x >= surface.left &&
          y >= surface.top &&
          x + width <= surface.right &&
          y + height <= surface.bottom &&
          !occupied.some(
            (r) => x < r.right && x + width > r.left && y < r.bottom && y + height > r.top,
          )
        )
      }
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
        const digits = button.querySelector('.branch-count')?.textContent?.length ?? 0
        const number = digits && (digits + 1) * small
        const mark = button.dataset.kind ? markSize : 0
        // Keep the narrow selection gutter just below a group header free.
        const underHeader = headers.some(
          (r) => r.left <= left + 1 && r.right > left && top >= r.bottom && top - r.bottom < full,
        )
        const middle = left + width / 2
        const shoulder = top + Math.min(small, height / 2 - port)
        // Find the first corner with room for the bare chip. Its number and
        // mark must not influence the choice: they come and go with a fold,
        // and a second click has to land on the chip again.
        function seat(size: number) {
          // Every option keeps the card's own four ports operable. A narrow
          // image against the top edge has no room above either side port,
          // so the last two put the chip beyond them. An option with an `end`
          // grows left from there instead of right.
          const options = [
            { side: 'above', x: left + small - size, y: top - size, end: middle - port },
            { side: 'right', x: right - small, y: top - size },
            { side: 'after', x: right, y: shoulder - size },
            { side: 'beside', x: left - size, y: shoulder - size, end: left },
            { side: 'next', x: right + port, y: top },
            { side: 'previous', x: left - port - size, y: top, end: left - port },
          ]
          for (const { side, x, y, end = Infinity } of options) {
            if (underHeader && (side === 'above' || side === 'beside')) continue
            if (side === 'right' && x < middle + port) continue
            // Allow for rounding where the bare chip ends exactly at `end`.
            if (x + size <= end + 0.01 && fits(x, y, size, size)) return { side, x, y, size, end }
          }
        }
        const corner = seat(full) ?? seat(small)
        // Reserve room for a longer chip. These widths are upper bounds, so
        // CSS slides the real one left from its own size. Placing it from the
        // reserved start would uncover part of the bare chip at the far end.
        function grow(extra: number) {
          if (!corner) return
          const { x, y, size, end } = corner
          const start = Math.min(x, end - size - extra)
          if (extra && !fits(start, y, size + extra, size)) return
          occupied.push(new DOMRect(start, y, size + extra, size))
          return true
        }
        if (corner) {
          button.style.setProperty('--start', `${corner.x - left}px`)
          button.style.setProperty('--end', `${corner.end - left}px`)
        }
        let form: Form
        if (corner?.size === full) {
          if (grow(number + mark)) form = 'full'
          else if (mark && grow(mark)) form = 'short'
          else {
            grow(0)
            form = mark ? 'square' : 'short'
          }
        } else if (grow(mark && small)) form = 'mini'
        else {
          grow(0)
          form = mark ? 'split' : 'mini'
        }
        button.dataset.form = form
        button.dataset.tight = String(form !== 'full' && form !== 'short')
        button.dataset.corner = corner?.side ?? 'blocked'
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
