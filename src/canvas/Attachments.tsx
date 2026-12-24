/** A single image without text fills the block. Other files share the same
 * preview controls in a strip under the block's text or editor. */
import { useEffect, useRef, useState } from 'react'
import type { FileRef } from '../board-document'
import type { BlockFlowNode } from './BlockNode'

function Thumbnail({
  folder,
  file,
  onReady,
}: {
  folder: string
  file: FileRef
  onReady?: () => void
}) {
  const [src, setSrc] = useState<string>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    window.tangent.preview(folder, file).then(
      (result) => {
        if (!active) return
        if (result.kind === 'image') setSrc(result.src)
        else setFailed(true)
      },
      () => {
        if (active) setFailed(true)
      },
    )
    return () => {
      active = false
    }
  }, [folder, file])
  useEffect(() => {
    if (failed) onReady?.()
  }, [failed, onReady])
  if (failed) return <span className="missing-image">Image unavailable</span>
  return (
    <img
      draggable={false}
      src={src}
      alt={file.name}
      onLoad={onReady}
      onError={() => setFailed(true)}
    />
  )
}

export function Attachments({
  data,
  image,
  measurement,
}: {
  data: BlockFlowNode['data']
  image?: FileRef
  measurement?: { imageReady: () => void }
}) {
  const { folder, block, preview } = data
  if (image) {
    return (
      <>
        <Thumbnail
          key={image.path}
          folder={folder}
          file={image}
          onReady={measurement?.imageReady}
        />
        <button
          type="button"
          className="caption nodrag nopan"
          onClick={() => preview(image)}
          aria-label={`Preview ${image.name}`}
          title={`Preview ${image.name}`}
        >
          <span>{image.name}</span>
        </button>
        <ResizeCorner data={data} />
      </>
    )
  }

  return <AttachmentStrip files={block.files} data={measurement ? undefined : data} />
}

// A stack is measured once before it enters React Flow. The strip keeps
// identical dimensions there without requesting a second copy of each image.
export function AttachmentStrip({
  files,
  data,
}: {
  files: FileRef[]
  data?: BlockFlowNode['data']
}) {
  // Multiple slots can point to the same content. Count occurrences per
  // asset so removing an unrelated chip never reloads a later thumbnail.
  const occurrences = new Map<string, number>()
  return (
    <div className="attachments">
      {files.map((file, index) => {
        const occurrence = occurrences.get(file.path) ?? 0
        occurrences.set(file.path, occurrence + 1)
        const extension = file.name.slice(file.name.lastIndexOf('.') + 1)
        return (
          <div className="attachment nodrag nopan" key={`${file.path}/${occurrence}`}>
            <button
              type="button"
              aria-label={`Preview ${file.name}`}
              title={`${file.name} · ${file.mediaType}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => data?.preview(file)}
            >
              {file.mediaType.startsWith('image/') ? (
                data ? (
                  <Thumbnail folder={data.folder} file={file} />
                ) : (
                  <span className="thumbnail" />
                )
              ) : (
                <span className="file-type">
                  {extension !== file.name && extension
                    ? extension
                    : file.mediaType.split('/').at(-1)}
                </span>
              )}
              <span className="file-name">{file.name}</span>
            </button>
            {data?.editing && (
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                // Don't blur the editor and unmount the button before click.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => data.detach(data.block.id, index)}
              >
                ×
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}

// Only width belongs on disk. Natural image height and React Flow's measurement
// keep the aspect ratio and arrow endpoints in sync at every zoom.
function ResizeCorner({ data }: { data: BlockFlowNode['data'] }) {
  const drag = useRef<{ x: number; width: number; zoom: number } | undefined>(undefined)
  return (
    <button
      className="resize-image nodrag nopan"
      type="button"
      aria-label="Resize image"
      onPointerDown={(event) => {
        const block = event.currentTarget.parentElement
        if (event.button !== 0 || !block) return
        event.stopPropagation()
        const width = block.offsetWidth
        drag.current = {
          width,
          x: event.clientX,
          zoom: block.getBoundingClientRect().width / width,
        }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        const start = drag.current
        if (start)
          data.resize(
            data.block.id,
            Math.round(start.width + (event.clientX - start.x) / start.zoom),
          )
      }}
      onLostPointerCapture={() => {
        drag.current = undefined
        data.endResize()
      }}
    />
  )
}
