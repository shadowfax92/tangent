/** The single React Flow node for owner and agent blocks. The document owns every edit. */
import type { Node, NodeProps } from '@xyflow/react'
import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { contentOf } from '../board-document/runs'
import type { Block, FileRef, Run } from '../board-document'
import { blockLabel } from '../board-document/groups'
import type { CardNode } from './Groups'
import { BranchButton, type Disclosure } from './BranchButton'
import { ArrowHandles } from './Arrows'
import { Attachments } from './Attachments'
import { Formatted } from './Preview'
import { shortcuts } from './keys'
import { RunOrigin } from './RunOrigin'
import type { ChangedBlock } from '../board-document/continuation'
import { cardWidth, imageOf, type WidthLimits } from './cardWidth'
import type { Size } from './drawing'
import { useCardWidth } from './WidthCorners'

type Content = Pick<Block, 'title' | 'text'>

export type CanvasNode = (BlockFlowNode | CardNode) & { fullHeight?: number }
export type BlockFlowNode = Node<
  {
    block: Block
    branch?: Disclosure
    run?: Run
    change?: ChangedBlock
    visitChange: (id: string) => void
    child: boolean
    stacked: boolean
    editing: boolean
    compact: boolean
    expanded: boolean
    expand: (id: string) => void
    edit: (id: string, content: Content) => void
    finish: () => void
    folder: string
    preview: (file: FileRef) => void
    detach: (id: string, index: number) => void
    resize: (id: string, width: number) => void
    endResize: () => void
    limits: WidthLimits
    saveWidth: (id: string, width: number, held?: boolean) => void
    rememberSize: (id: string, size: Size) => void
  },
  'block'
>

// The wire format separates the title and body. A title followed by a single
// newline and a title alone have identical content. Let the textarea retain that
// newline (and its caret) until the next character, including across re-renders.
function Editor({ data, measured }: { data: BlockFlowNode['data']; measured: boolean }) {
  const {
    block: { title, text },
    edit,
    finish,
  } = data
  const editor = useRef<HTMLTextAreaElement>(null)
  const source = title === undefined ? text : `# ${title}${text ? `\n${text}` : ''}`
  useLayoutEffect(() => {
    const input = editor.current
    if (!input) return
    const current = contentOf(input.value)
    // Undo and redo may replace the text while focus remains in this block.
    if (current.title !== title || current.text !== text) input.value = source
  }, [source, title, text])
  useLayoutEffect(() => {
    // React Flow hides a node until its first measurement. Earlier focus silently fails.
    if (measured && editor.current) {
      const input = editor.current
      input.focus({ preventScroll: true })
      input.setSelectionRange(input.value.length, input.value.length)
    }
  }, [measured])
  return (
    <>
      <textarea
        className="nodrag nopan"
        ref={editor}
        aria-label="Block text"
        rows={1}
        defaultValue={source}
        onChange={(event) => edit(data.block.id, contentOf(event.currentTarget.value))}
        onBlur={finish}
      />
      <div className="edit-hint">
        {data.block.author === 'user' && (
          <>
            <kbd>{shortcuts.run[0]}</kbd> run
          </>
        )}
        <kbd>{shortcuts.child[0]}</kbd> block below
        <kbd>{shortcuts.finish[0]}</kbd> done
      </div>
    </>
  )
}

// Measure the formatted layout, including wrapping and font loads. Clipping is
// visual only. Markdown never mounts raw HTML, navigates or requests images.
export const BlockText = memo(function BlockText({
  title,
  text,
  expanded = false,
  onExpand,
}: Content & { expanded?: boolean; onExpand?: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  useLayoutEffect(() => {
    const element = box.current
    if (!element || expanded) return
    const measure = () => setOverflow(element.scrollHeight > element.clientHeight)
    const observer = new ResizeObserver(measure)
    observer.observe(element.firstElementChild ?? element)
    measure()
    return () => observer.disconnect()
  }, [expanded])

  return (
    <>
      <div ref={box} className="text" data-expanded={expanded}>
        <Formatted text={title === undefined ? text : `# ${title}\n\n${text}`} />
      </div>
      {overflow && !expanded && (
        <button
          type="button"
          className="more nodrag nopan"
          onClick={(event) => {
            event.stopPropagation()
            onExpand?.()
          }}
        >
          more
        </button>
      )}
    </>
  )
})

// React Flow also passes drag state, absolute position and interaction flags. Keep
// those out of the memoized contents so panning and other blocks' edits stay cheap.
export function BlockNode({ data, selected, width: measured }: NodeProps<BlockFlowNode>) {
  const { branch, ...content } = data
  const { width, sizing, corners } = useCardWidth(data)
  // Tab visits the content, then the branch chip, then the width slider.
  return (
    <>
      <BlockView
        {...content}
        selected={selected}
        measured={Boolean(measured)}
        liveWidth={sizing ? width : undefined}
      />
      {branch && <BranchButton branch={branch} block={data.block} width={width} />}
      {corners}
    </>
  )
}

/** Auto arrange and Zoom borrow this view without React Flow handles. Only a
 * standalone image needs a load signal, since strips have fixed slots. */
export const BlockView = memo(function BlockView(
  data: BlockFlowNode['data'] & {
    selected: boolean
    measured: boolean
    measurement?: { imageReady: () => void }
    liveWidth?: number
  },
) {
  const { block, editing, run, change, selected, compact, measured, expand } = data
  const onExpand = useCallback(() => expand(block.id), [expand, block.id])
  const agent = run?.agent
  const changedName =
    change && ('deleted' in change ? `Deleted block ${change.id}` : blockLabel(change))
  const unread = block.unread && <span className="unread" role="img" aria-label="Unread" />
  const mark = change && !compact && (
    <button
      type="button"
      className="changed-above nodrag nopan"
      title={changedName}
      aria-label={`Changed above · ${changedName}`}
      disabled={'deleted' in change}
      onClick={(event) => {
        event.stopPropagation()
        data.visitChange(change.id)
      }}
    >
      changed above
    </button>
  )
  // Opt-in commit probe for the large-board test. DOM mutations alone cannot
  // detect a redundant React redraw that produced identical markup.
  useLayoutEffect(() => {
    const observer = (window as Window & { onBlockCommit?: (id: string) => void }).onBlockCommit
    observer?.(block.id)
  })
  const image = imageOf(block, data)
  return (
    <div
      className="block"
      data-image={Boolean(image)}
      data-sizing={data.liveWidth !== undefined}
      style={{ width: data.liveWidth ?? cardWidth(block, data, data.limits) }}
      data-child={data.child}
      data-selected={selected}
      data-editing={editing}
      data-compact={compact && !editing && !image}
      data-author={block.author}
    >
      {data.child && !compact && !editing ? (
        <>
          {unread}
          {mark}
        </>
      ) : (
        block.author === 'ai' && (
          <div className="agent" data-agent={agent}>
            {compact && !editing ? null : (agent ?? 'AI')}
            {unread}
            {mark}
          </div>
        )
      )}
      {editing ? (
        <Editor data={data} measured={measured} />
      ) : compact && !image ? (
        <span className="block-label">{blockLabel(block)}</span>
      ) : (
        !image && (
          <BlockText
            title={block.title}
            text={block.text}
            expanded={data.expanded}
            onExpand={data.measurement ? undefined : onExpand}
          />
        )
      )}
      {run?.status === 'done' && run.error && !compact && (
        <div className="answer-warning" role="note">
          {run.error}
        </div>
      )}
      {run && !data.child && !compact && !editing && <RunOrigin run={run} />}
      {block.files.length > 0 && (image || editing || !compact) && (
        <Attachments data={data} image={image} measurement={data.measurement} />
      )}
      {!data.measurement && <ArrowHandles />}
    </div>
  )
})
