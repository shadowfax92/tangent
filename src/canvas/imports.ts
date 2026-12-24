/** Translate file gestures into one history entry, preserving the original target
 * and board coordinates across the asynchronous copy in the main process. */
import type { XYPosition } from '@xyflow/react'
import { type DragEvent, type RefObject, useLayoutEffect, useRef } from 'react'
import type { Board, Command, FileRef } from '../board-document'
import type { BoardHistory } from './history'
import { inInstructions } from './keys'
import { metrics } from './placement'

type ImportContext = {
  canvas: RefObject<HTMLElement | null>
  folder: string
  view: Board['view']
  history: BoardHistory
  busy: boolean
  editing?: string
  enqueue: (action: () => Promise<void>) => void
  select: (ids: Set<string>) => void
  notice: (message: string) => void
}

export function useFileImports({
  canvas,
  folder,
  view,
  history,
  busy,
  editing,
  enqueue,
  select,
  notice,
}: ImportContext) {
  const pointer = useRef<XYPosition | undefined>(undefined)

  function position(cursor = pointer.current) {
    const bounds = canvas.current?.getBoundingClientRect()
    if (!bounds) return
    const { zoom } = view
    if (
      cursor &&
      cursor.x >= bounds.left &&
      cursor.x < bounds.right &&
      cursor.y >= bounds.top &&
      cursor.y < bounds.bottom
    ) {
      return {
        x: (cursor.x - bounds.left - view.x) / zoom,
        y: (cursor.y - bounds.top - view.y) / zoom,
      }
    }
    return {
      x: (bounds.width / 2 - view.x) / zoom - metrics().width / 2,
      y: (bounds.height / 3 - view.y) / zoom,
    }
  }

  function add(files?: File[], target?: string, point = position()) {
    if (!point || busy) return
    enqueue(async () => {
      const refs: FileRef[] = []
      if (files) {
        for (const file of files) {
          const ref = await window.tangent.importFile(folder, file, !target)
          if (ref) refs.push(ref)
        }
      } else {
        const image = await window.tangent.pickImage(folder)
        if (image) refs.push(image)
      }
      if (!refs.length) {
        if (files) notice('Drop files on a block, or images anywhere on the canvas.')
        return
      }

      if (target) {
        if (!history.hasBlock(target)) return
        history.dispatch({
          type: 'batch',
          commands: refs.map((file) => ({
            type: 'attach',
            id: target,
            file,
          })),
        })
        return
      }

      const { width, columnGap } = metrics()
      const ids = new Set<string>()
      const commands: Command[] = refs.map((file, index) => {
        const id = crypto.randomUUID()
        ids.add(id)
        return {
          type: 'insert',
          block: {
            id,
            author: 'user',
            text: '',
            files: [file],
            rev: 0,
            createdAt: new Date().toISOString(),
            x: point.x + index * (width + columnGap),
            y: point.y,
          },
        }
      })
      history.dispatch({ type: 'batch', commands })
      if (!(document.activeElement instanceof HTMLTextAreaElement)) select(ids)
    })
  }

  // Without an editor, paste targets the document body. Copy the FileList
  // during the event, before Chromium clears the transient data transfer.
  useLayoutEffect(() => {
    function move(event: PointerEvent) {
      pointer.current = { x: event.clientX, y: event.clientY }
    }
    function paste(event: ClipboardEvent) {
      const files = event.clipboardData?.files
      if (files?.length && inInstructions(event.target)) {
        event.preventDefault()
        return
      }
      if (
        !files?.length ||
        event.defaultPrevented ||
        event.target instanceof HTMLInputElement ||
        document.querySelector(
          'dialog[open], .model-details:popover-open, .board-settings:popover-open',
        )
      )
        return
      event.preventDefault()
      add(Array.from(files), editing)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('paste', paste)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('paste', paste)
    }
  })

  return {
    pick: () => add(),
    onDragOver(event: DragEvent) {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    },
    onDrop(event: DragEvent) {
      if (!event.dataTransfer.files.length) return
      event.preventDefault()
      const node =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('.react-flow__node')
          : null
      // A card stands for several blocks and cannot own an attachment.
      if (node?.classList.contains('react-flow__node-card')) {
        notice('Expand the group to attach a file to a block.')
        return
      }
      add(
        Array.from(event.dataTransfer.files),
        node ? node.dataset.id : undefined,
        position({ x: event.clientX, y: event.clientY }),
      )
    },
  }
}
