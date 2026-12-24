/** Render the same ordered messages we copy. Read names from the board even for offscreen blocks. */
import { useLayoutEffect, useRef } from 'react'
import type { Block, BoardPath, Run } from '../board-document'
import { AnswerScope, type AnswerLink, type SetParts } from './AnswerScope'
import { type Starts, StartLines } from './RunOrigin'

type PathPanelProps = {
  instructions: string
  readOnly: boolean
  beginEdit?: () => void
  edit: (text: string) => void
  finishEdit: () => void
  clear: () => void
  path?: BoardPath
  answerLinks: ReadonlyMap<string, AnswerLink>
  changeParts: SetParts
  starts: Starts
  blocks: Block[]
  reached: ReadonlySet<string>
  grouped: ReadonlyMap<string, string>
  byRun: ReadonlyMap<string, Run>
  selectionCount: number
  select: (id: string) => void
  notify: (message: string) => void
}

function summary({ messages }: BoardPath) {
  const words = messages.reduce((sum, { message }) => sum + (message.match(/\S+/g)?.length ?? 0), 0)
  const count = messages.length
  return `${count} ${count === 1 ? 'block' : 'blocks'} · ${words} ${words === 1 ? 'word' : 'words'}`
}

export function PathPanel({
  instructions,
  readOnly,
  beginEdit,
  edit,
  finishEdit,
  clear,
  path,
  answerLinks,
  changeParts,
  starts,
  blocks,
  reached,
  grouped,
  byRun,
  selectionCount,
  select,
  notify,
}: PathPanelProps) {
  const list = useRef<HTMLOListElement>(null)
  const selectedId = path?.inputs.at(-1)?.blockId
  useLayoutEffect(() => {
    const pane = list.current
    const target = pane?.querySelector('li:has([aria-current])')
    if (!selectedId || !pane || !target) return

    // New selections reveal the target's first lines. Follow changes in
    // available height (wrapped predictions) until the reader scrolls away.
    let shown = pane.scrollTop
    const reveal = () => {
      if (pane.scrollTop < Math.min(shown, pane.scrollHeight - pane.clientHeight) - 1) return
      const top = target.getBoundingClientRect().top - pane.getBoundingClientRect().top
      pane.scrollTop += top - Number.parseFloat(getComputedStyle(pane).paddingTop)
      shown = pane.scrollTop
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(pane)
    observer.observe(target)
    return () => observer.disconnect()
  }, [selectedId])

  const editor = useRef<HTMLTextAreaElement>(null)
  const byId = new Map(blocks.map((block) => [block.id, block]))

  const incoming = new Map<string, AnswerLink[]>()
  for (const link of answerLinks.values()) {
    const { to } = link.arrow
    const links = incoming.get(to) ?? []
    links.push(link)
    incoming.set(to, links)
  }

  async function copy(snapshot: BoardPath) {
    const lines = snapshot.messages.map((message) => JSON.stringify(message)).join('\n')
    try {
      await window.tangent.copyPath(lines)
      notify('Path copied as JSON')
    } catch {
      notify('Could not copy the path')
    }
  }

  return (
    <aside className="path-panel" aria-label="What the agent gets">
      <div className="path-header">
        <strong>What the agent gets</strong>
      </div>
      <div className="board-instructions">
        <div>
          <label htmlFor="board-instructions">Board instructions</label>
          {instructions && (
            <button
              type="button"
              className="clear-instructions"
              disabled={readOnly}
              aria-label="Clear board instructions"
              onClick={() => {
                clear()
                editor.current?.focus()
              }}
            >
              Clear
            </button>
          )}
        </div>
        <textarea
          id="board-instructions"
          ref={editor}
          rows={3}
          aria-describedby="instructions-hint"
          placeholder="e.g. Cite sources and use plain language."
          readOnly={readOnly}
          value={instructions}
          onFocus={beginEdit}
          onChange={(event) => edit(event.currentTarget.value)}
          onBlur={finishEdit}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) event.preventDefault()
          }}
          onDrop={(event) => {
            if (event.dataTransfer.files.length) event.preventDefault()
          }}
        />
        <span id="instructions-hint">
          {readOnly
            ? 'Instruction revision limit reached.'
            : 'Added to every new run on this board.'}
        </span>
      </div>
      {path ? (
        <>
          <div className="path-summary">
            <strong>Block path</strong>
            <span>{summary(path)}</span>
          </div>
          <ol ref={list} className="path-list">
            {path.inputs.map(({ blockId }, index) => {
              const block = byId.get(blockId)
              const message = path.messages[index]
              if (!block || !message) return null
              const agent = block.runId ? byRun.get(block.runId)?.agent : undefined
              const selected = index === path.inputs.length - 1
              return (
                <li key={blockId}>
                  {incoming.get(blockId)?.map((link) => (
                    <AnswerScope key={link.arrow.id} link={link} change={changeParts} />
                  ))}
                  <button
                    type="button"
                    className="path-message"
                    aria-current={selected || undefined}
                    onClick={() => select(blockId)}
                  >
                    <span className="agent" data-agent={agent}>
                      {message.type === 'user' ? 'You' : (agent ?? 'AI')}
                      {selected && ' · Selected'}
                      {!reached.has(blockId)
                        ? ' · Hidden in branch'
                        : grouped.has(blockId) && ' · In group'}
                    </span>
                    <span className="path-text" data-author={message.type}>
                      {block.title ? (
                        <>
                          <strong>{block.title}</strong>
                          {message.message.slice(block.title.length)}
                        </>
                      ) : (
                        message.message
                      )}
                    </span>
                    {block.files.length > 0 && (
                      <span className="path-files">
                        {block.files.map((file) => file.name).join('  ')}
                      </span>
                    )}
                  </button>
                </li>
              )
            })}
          </ol>
          {starts.length > 0 && (
            <div className="path-starts">
              <h2>How each agent starts</h2>
              <StartLines starts={starts} />
            </div>
          )}
          <div className="path-footer">
            <button type="button" className="copy-path" onClick={() => copy(path)}>
              <svg aria-hidden="true" viewBox="0 0 16 16">
                <rect x="5.5" y="5.5" width="8" height="9" rx="1.5" />
                <path d="M3 11H2.5A1 1 0 0 1 1.5 10V2.5a1 1 0 0 1 1-1H9a1 1 0 0 1 1 1V3" />
              </svg>
              Copy as JSON
            </button>
            <span>Path only</span>
          </div>
        </>
      ) : (
        <p className="path-empty">
          {selectionCount ? `${selectionCount} blocks selected.` : 'No block selected.'} Select one
          block to see its path.
        </p>
      )}
    </aside>
  )
}
