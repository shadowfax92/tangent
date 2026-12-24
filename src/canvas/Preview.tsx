/** The modal sheet owns preview focus and keyboard dismissal. The bridge
 * handles all reads and hands other file types directly to native Quick Look. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { FileRef } from '../board-document'
import type { FileAction, Preview } from '../bridge'

// Stable component identities keep the table's scroll position when More
// rerenders the block. Both readers show links and image labels without I/O.
const components: Components = {
  a: ({ children }) => <span className="link">{children}</span>,
  img: ({ alt }) => <span>{alt}</span>,
  table: ({ children }) => (
    <div
      className="table-scroll"
      onWheelCapture={(event) => {
        // Intercept sideways input before React Flow pans, leaving native
        // scrolling intact even at the table edges. Zoom and vertical pan pass through.
        const { currentTarget, ctrlKey, metaKey, deltaX, deltaY } = event
        if (ctrlKey || metaKey || Math.abs(deltaX) <= Math.abs(deltaY)) return
        if (currentTarget.scrollWidth > currentTarget.clientWidth) event.stopPropagation()
      }}
    >
      <table>{children}</table>
    </div>
  ),
}

/** Blocks, layout measurements and Markdown files share one in-flow rendering. */
export function Formatted({ text }: { text: string }) {
  return (
    <div className="markdown">
      <Markdown remarkPlugins={[[remarkGfm, { singleTilde: false }]]} components={components}>
        {text}
      </Markdown>
    </div>
  )
}

export function PreviewSheet({
  folder,
  file,
  close,
}: {
  folder: string
  file: FileRef
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [content, setContent] = useState<Preview>()
  const [error, setError] = useState<string>()
  useLayoutEffect(() => {
    dialog.current?.showModal()
    return window.tangent.onClosePreview(() => dialog.current?.close())
  }, [])
  useEffect(() => {
    let active = true
    window.tangent.preview(folder, file).then(
      (value) => {
        if (!active) return
        if (value.kind === 'quickLook') dialog.current?.close()
        else setContent(value)
      },
      (reason) => {
        if (active) setError(reason.message)
      },
    )
    return () => {
      active = false
    }
  }, [folder, file])

  function act(action: FileAction) {
    setError(undefined)
    window.tangent.fileAction(folder, file, action).catch((reason) => setError(reason.message))
  }

  return (
    <dialog
      className="preview"
      ref={dialog}
      aria-label={`Preview ${file.name}`}
      onCancel={close}
      onClose={close}
    >
      <form method="dialog">
        <h3 title={file.name}>{file.name}</h3>
        <button type="button" onClick={() => act('open')}>
          Open
        </button>
        <button type="button" onClick={() => act('reveal')}>
          Show in Finder
        </button>
        <button type="submit" aria-label="Close preview" className="close-keys">
          ×
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      <div className="preview-content">
        {content?.kind === 'markdown' && <Formatted text={content.text} />}
        {content?.kind === 'image' && <img src={content.src} alt={file.name} />}
        {content?.kind === 'html' && (
          <iframe title={file.name} sandbox="allow-scripts" src={content.src} />
        )}
      </div>
    </dialog>
  )
}
