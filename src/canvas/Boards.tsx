/** The sidebar outlives the canvas. Each switch replaces React Flow, selection and undo
 * history together, only after the board store has flushed and accepted the switch. */
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import { type SettingsState, agents } from '../agents'
import type { BoardEntry, BoardSummary } from '../board-store'
import type { OpenBoard } from '../bridge'
import { AgentSheet } from './AgentSheet'
import { StopAll } from './RunControls'
import { Canvas } from './Canvas'
import { shortcuts } from './keys'

const api = window.tangent

function summary({ folder, board }: OpenBoard): BoardSummary {
  return { folder, title: board.title, workdir: board.workdir, count: board.blocks.length }
}

export function Boards() {
  const [entries, setEntries] = useState<BoardEntry[]>([])
  const [open, setOpen] = useState<OpenBoard>()
  const [editing, setEditing] = useState<string>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [state, setState] = useState<SettingsState>({})
  const preferences = state.settings
  const [showSettings, setShowSettings] = useState(false)
  const [running, setRunning] = useState<string[]>([])
  const queue = useRef(Promise.resolve())

  // More belongs to this window, above the keyed canvas and outside undo.
  // Restored copies can share both document and block IDs across folders.
  const [expandedByFolder, setExpandedByFolder] = useState(
    () => new Map<string, ReadonlySet<string>>(),
  )
  const expand = useCallback(
    (id: string) => {
      if (!open) return
      setExpandedByFolder((previous) =>
        new Map(previous).set(open.folder, new Set(previous.get(open.folder)).add(id)),
      )
    },
    [open],
  )

  // An input blur can submit a rename just before a click opens another board.
  // Keep the responses in gesture order and pause canvas input during the handoff.
  // File imports share this queue so a switch flushes their final command.
  // They can leave the canvas interactive while the board store copies bytes.
  const run = useCallback((action: () => Promise<void>, pause = true) => {
    if (pause) setBusy(true)
    const next = queue.current.then(async () => {
      setError(undefined)
      try {
        await action()
      } catch (error) {
        setError(error instanceof Error ? error.message : String(error))
      }
    })
    queue.current = next
    void next.then(() => {
      if (queue.current === next) setBusy(false)
    })
  }, [])

  const restore = useCallback(async () => {
    const { entries, preferred } = await api.list()
    setEntries(entries)
    // Keep the sidebar usable even if every existing document is broken.
    if (preferred) setOpen(await api.load(preferred))
    else if (!entries.length) {
      const opened = await api.create()
      setOpen(opened)
      setEntries([summary(opened)])
    }
  }, [])

  const create = useCallback(() => {
    // A native menu or shortcut does not blur the current name field by itself.
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
    run(async () => {
      const opened = await api.create()
      setOpen(opened)
      setEntries((rows) => [summary(opened), ...rows])
      setEditing(opened.folder)
    })
  }, [run])

  // Stop also covers a launch still measuring in the current renderer.
  // Main cannot cancel it yet because it has no reservation or run ID.
  const cancelPlacement = useRef<(() => void) | undefined>(undefined)
  const stopAll = useCallback(() => {
    cancelPlacement.current?.()
    void api.cancelAll().catch((reason) => setError(reason.message))
  }, [])

  useLayoutEffect(() => {
    run(async () => {
      try {
        setState(await api.agentSettings())
      } catch (error) {
        setError(error instanceof Error ? error.message : 'Check agent settings.')
      }
      await restore()
    })
    // Subscribe before asking for the count. A completion from another board
    // can race this initial reply when reopening the window on macOS.
    let awaitingSnapshot = true
    const unsubscribeRunning = api.onRunning((folders) => {
      awaitingSnapshot = false
      setRunning(folders)
    })
    void api
      .runningFolders()
      .then((folders) => {
        if (awaitingSnapshot) setRunning(folders)
      })
      .catch((reason) => setError(reason.message))
    const settings = () => {
      if (!document.querySelector('dialog[open]')) setShowSettings(true)
    }
    const unsubscribeSettings = api.onSettings(settings)
    function keydown(event: KeyboardEvent) {
      if (event.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey)
        return
      const key = event.key.toLowerCase()
      if (key !== 'n' && key !== '.' && key !== ',') return
      event.preventDefault()
      if (event.repeat) return
      if (key === '.') stopAll()
      else if (key === ',') settings()
      else create()
    }
    const unsubscribe = api.onNewBoard(create)
    window.addEventListener('keydown', keydown)
    return () => {
      awaitingSnapshot = false
      unsubscribeRunning()
      unsubscribeSettings()
      unsubscribe()
      window.removeEventListener('keydown', keydown)
    }
  }, [create, restore, run, stopAll])

  function switchTo(folder: string) {
    if (!busy && open?.folder === folder) return
    run(async () => {
      try {
        const opened = await api.load(folder)
        setOpen(opened)
        setEntries((rows) => rows.map((row) => (row.folder === folder ? summary(opened) : row)))
      } catch (error) {
        // A file may have become unreadable since launch. Retain the old canvas
        // on failure and replace the stale sidebar entry with its warning.
        const { entries } = await api.list()
        setEntries(entries)
        // A parse error is already displayed beside its folder. A failed
        // flush or a missing folder needs a separate action error.
        if (!entries.some((row) => row.folder === folder && 'error' in row)) throw error
      }
    })
  }

  function update(entry: BoardSummary | null) {
    if (!entry) return
    setEntries((rows) => {
      const current = rows.find((row) => row.folder === entry.folder)
      if (
        current &&
        !('error' in current) &&
        current.title === entry.title &&
        current.workdir === entry.workdir
      )
        return rows
      return [entry, ...rows.filter((row) => row !== current)]
    })
  }

  function onEdit(folder: string, count: number) {
    // Do not scan the disk on every keystroke or during a pan.
    setEntries((rows) => {
      const row = rows.find((row) => row.folder === folder)
      if (!row || 'error' in row || (row === rows[0] && row.count === count)) return rows
      return [{ ...row, count }, ...rows.filter((other) => other !== row)]
    })
  }

  function trash(folder: string) {
    run(async () => {
      // Main knows which board was open when the OS completed the move.
      const result = await api.trash(folder)
      if (result === 'cancelled') return
      if (result === 'closed') {
        setOpen(undefined)
        await restore()
      } else {
        setEntries((rows) => rows.filter((row) => row.folder !== folder))
      }
    })
  }

  const current = entries.find((entry) => entry.folder === open?.folder)
  return (
    <>
      <aside aria-label="Boards">
        <div className="titlebar" />
        <h2>Boards</h2>
        <div className="board-list">
          {entries.map((entry) => {
            const { folder } = entry
            if ('error' in entry) {
              return (
                <div className="board-warning" role="alert" key={folder}>
                  <strong>⚠ {folder}</strong>
                  {entry.error}
                </div>
              )
            }
            return (
              <div
                className="board-row"
                key={folder}
                data-running={running.includes(folder)}
                aria-current={open?.folder === folder ? 'page' : undefined}
              >
                {editing === folder ? (
                  <BoardName
                    title={entry.title}
                    finish={(title) => {
                      setEditing(undefined)
                      if (title && title !== entry.title)
                        run(async () => update(await api.rename(folder, title)))
                    }}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      className="board-name"
                      title={entry.title}
                      onClick={() => switchTo(folder)}
                      onDoubleClick={() => setEditing(folder)}
                    >
                      <span>{entry.title}</span>
                      <small aria-hidden="true">{entry.count}</small>
                    </button>
                    <Settings
                      entry={entry}
                      workdir={(action) =>
                        run(async () => update(await api.workdir(folder, action)))
                      }
                      show={() => run(() => api.showInFinder(folder))}
                      trash={() => trash(folder)}
                    />
                  </>
                )}
              </div>
            )
          })}
        </div>
        {error && (
          <div className="board-warning" role="alert">
            {error}
          </div>
        )}
        <button type="button" className="new-board" onClick={create}>
          <svg aria-hidden="true" viewBox="0 0 16 16">
            <path d="M8 3v10M3 8h10" />
          </svg>
          {shortcuts.newBoard[1]} <small>{shortcuts.newBoard[0]}</small>
        </button>
      </aside>
      {open ? (
        <Canvas
          key={open.folder}
          folder={open.folder}
          directory={open.directory}
          initial={open.board}
          expanded={expandedByFolder.get(open.folder)}
          expand={expand}
          preferences={preferences}
          remember={(lastUsed) =>
            setState((current) =>
              current.settings ? { settings: { ...current.settings, lastUsed } } : current,
            )
          }
          busy={busy}
          cancelPlacement={cancelPlacement}
          settings={current && !('error' in current) ? current : open.board}
          onEdit={onEdit}
          enqueueImport={(action) => run(action, false)}
        />
      ) : (
        <main>
          <div className="titlebar" />
          {!busy && <div className="load-error">Choose a board or create a new one.</div>}
        </main>
      )}
      <StopAll count={running.length} stop={stopAll} />
      {(state.issue || !!state.migrated?.length) && (
        <button
          type="button"
          className="agent-notice"
          data-issue={!!state.issue}
          onClick={() => setShowSettings(true)}
        >
          {state.issue ??
            `${state.migrated?.map((id) => agents[id].name).join(', ')} now use Native. Choose Ark automatic in Settings to keep using Ark.`}
          <strong>Settings…</strong>
        </button>
      )}
      {showSettings && (
        <AgentSheet
          initial={state}
          boardId={open?.board.id}
          folder={open?.folder}
          workdir={current && !('error' in current) ? current.workdir : open?.board.workdir}
          reload={setState}
          close={() => setShowSettings(false)}
          saved={(settings) => {
            setState({ settings })
            setError(undefined)
          }}
        />
      )}
    </>
  )
}

function BoardName({ title, finish }: { title: string; finish: (title: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])
  return (
    <input
      aria-label="Board name"
      ref={input}
      defaultValue={title}
      onBlur={(event) => finish(event.currentTarget.value.trim())}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') event.currentTarget.value = title
        if (event.key === 'Escape' || event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }}
    />
  )
}

function Settings({
  entry,
  workdir,
  show,
  trash,
}: {
  entry: BoardSummary
  workdir: (action: 'choose' | 'reset') => void
  show: () => void
  trash: () => void
}) {
  const id = useId()
  return (
    <>
      <button
        type="button"
        className="board-options"
        popoverTarget={id}
        aria-label={`Settings for ${entry.title}`}
        title="Board settings"
      >
        <svg aria-hidden="true" viewBox="0 0 16 16">
          <path d="M3 8h.1M8 8h.1M13 8h.1" />
        </svg>
      </button>
      <div popover="auto" id={id} className="board-settings">
        <strong>{entry.title}</strong>
        <div>Works in</div>
        <button
          type="button"
          className="workdir"
          onClick={() => workdir('choose')}
          title="Choose folder"
        >
          <span>{entry.workdir ?? 'Board folder'}</span>
          <svg aria-hidden="true" viewBox="0 0 16 16">
            <path d="M2 4h5l2 2h5v7H2z" />
          </svg>
        </button>
        {entry.workdir && (
          <button type="button" onClick={() => workdir('reset')}>
            Use board folder
          </button>
        )}
        <button type="button" popoverTarget={id} popoverTargetAction="hide" onClick={show}>
          Show in Finder
        </button>
        <button type="button" popoverTarget={id} popoverTargetAction="hide" onClick={trash}>
          Move to Trash…
        </button>
      </div>
    </>
  )
}
