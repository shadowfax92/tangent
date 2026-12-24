/** Fixed window chrome. Counts and zoom come from the same board the canvas draws. */
import { ThemePicker } from './ThemePicker'
import type { Board } from '../board-document'
import { shortcuts, type Tool, zoomActions, type ZoomAction } from './keys'

const tools = [
  ['select', <path key="V" fill="currentColor" stroke="none" d="M2 2l12 6-5 1 3 5-2 1-3-5-4 3z" />],
  [
    'block',
    <g key="C">
      <rect x="2.5" y="3.5" width="11" height="9" rx="1.5" />
      <path d="M5 7h6M5 9.5h3" />
    </g>,
  ],
  ['arrow', <path key="A" d="M3 13L13 3M7 3h6v6" />],
  [
    'image',
    <g key="I">
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M2 11l4-4 3 3 2-2 3 3M11 6h.01" />
    </g>,
  ],
  ['hand', <path key="H" d="M8 2v12M2 8h12M6 4l2-2 2 2M6 12l2 2 2-2M4 6L2 8l2 2M12 6l2 2-2 2" />],
] as const

export function Toolbar({
  board,
  zoom,
  tool,
  choose,
  arrange,
  arranging,
  arrangeSelection,
  pathOpen,
  togglePath,
  showKeys,
}: {
  board: Board
  zoom: (action: ZoomAction) => void
  tool: Tool
  choose: (tool: Tool | 'image') => void
  arrange: () => void
  arranging: boolean
  arrangeSelection: boolean
  pathOpen: boolean
  togglePath: () => void
  showKeys: () => void
}) {
  const count = board.blocks.length
  const scope = arrangeSelection ? 'Auto arrange selection' : 'Auto arrange board'
  return (
    <header>
      <div className="heading">
        <h1>{board.title}</h1>
        <span>
          {count} {count === 1 ? 'block' : 'blocks'}
        </span>
      </div>
      <div className="tools" role="toolbar" aria-label="Canvas tools">
        {tools.map(([name, icon]) => {
          const [key, label] = shortcuts[name]
          return (
            <button
              type="button"
              key={key}
              aria-label={label}
              aria-pressed={name === tool}
              title={`${label} (${key})`}
              onClick={() => choose(name)}
            >
              <svg aria-hidden="true" viewBox="0 0 16 16">
                {icon}
              </svg>
              <span>{key}</span>
            </button>
          )
        })}
        <button
          type="button"
          className="arrange"
          aria-label={scope}
          title={
            arrangeSelection
              ? scope
              : 'Auto arrange board · Select two or more blocks to arrange just those'
          }
          disabled={count < 2 || arranging}
          onClick={arrange}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16">
            <rect x="5.5" y="1.5" width="5" height="4" rx="1" />
            <path d="M8 5.5V8M3 10.5V8h10v2.5" />
            <rect x="1" y="10.5" width="4" height="4" rx="1" />
            <rect x="11" y="10.5" width="4" height="4" rx="1" />
          </svg>
          <span>{arranging ? 'Arranging…' : 'Auto arrange'}</span>
        </button>
      </div>
      <div className="utilities">
        <ThemePicker />
        <button type="button" className="zoom" aria-label="Zoom" popoverTarget="zoom-menu">
          {Math.round(board.view.zoom * 100)}%
        </button>
        <div id="zoom-menu" popover="auto" className="zoom-menu">
          {zoomActions.map((action) => (
            <button
              type="button"
              key={action}
              popoverTarget="zoom-menu"
              popoverTargetAction="hide"
              onClick={() => zoom(action)}
            >
              {action === 'resetZoom' ? '100%' : shortcuts[action][1]}
              <small>{shortcuts[action][0]}</small>
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-label="Path panel"
          title={`${shortcuts.path[1]} (${shortcuts.path[0]})`}
          aria-expanded={pathOpen}
          onClick={togglePath}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16">
            <rect x="2" y="3" width="12" height="10" rx="2" />
            <path d="M10 3v10" />
          </svg>
        </button>
        <button type="button" aria-label="Keyboard shortcuts" onClick={showKeys}>
          ?
        </button>
      </div>
    </header>
  )
}

/** The modal keeps canvas shortcuts from firing behind the list. Escape closes it natively. */
export function KeyList({ dialog }: { dialog: React.RefObject<HTMLDialogElement | null> }) {
  return (
    <dialog ref={dialog} aria-labelledby="key-list-title">
      <form method="dialog">
        <h3 id="key-list-title">Keyboard shortcuts</h3>
        <button type="submit" className="close-keys" aria-label="Close shortcuts">
          ×
        </button>
      </form>
      <dl>
        {Object.values(shortcuts).map(([key, description, alias]) => (
          <div key={key} className="shortcut">
            <dt>{description}</dt>
            <dd>
              <kbd>{alias ? `${key} / ${alias}` : key}</kbd>
            </dd>
          </div>
        ))}
      </dl>
    </dialog>
  )
}
