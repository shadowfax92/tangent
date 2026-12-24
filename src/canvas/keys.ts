/** The toolbar, editor hints and shortcut sheet share the active canvas bindings. */
export const shortcuts = {
  select: ['V', 'Select'],
  block: ['C', 'Block'],
  arrow: ['A', 'Arrow'],
  image: ['I', 'Image'],
  hand: ['H', 'Hand'],
  preview: ['⌘Y', 'Preview first file'],
  path: ['P', 'Path panel and board instructions'],
  run: ['⌘↵', 'Run selected block'],
  stop: ['⌘.', 'Stop all runs'],
  child: ['Tab', 'Block below'],
  finish: ['Esc', 'Done editing or clear selection'],
  add: ['Shift + click', 'Add to selection'],
  all: ['⌘A', 'Select all'],
  remove: ['Delete', 'Delete selection'],
  pan: ['Space + drag', 'Pan'],
  fold: ['F', 'Fold or unfold branch'],
  collapse: ['⌘G', 'Collapse selection'],
  expand: ['⇧⌘G', 'Expand group'],
  resetZoom: ['⌘0', 'Zoom to 100%'],
  in: ['⇧+', 'Zoom in'],
  out: ['⇧-', 'Zoom out'],
  fit: ['⇧1', 'Fit board', '⌘1'],
  fitSelection: ['⇧2', 'Fit selection'],
  undo: ['⌘Z', 'Undo'],
  redo: ['⇧⌘Z', 'Redo'],
  newBoard: ['⌘N', 'New board'],
  settings: ['⌘,', 'Agent settings'],
  help: ['?', 'Keyboard shortcuts'],
} as const

export const zoomActions = ['in', 'out', 'fit', 'fitSelection', 'resetZoom'] as const
export type ZoomAction = (typeof zoomActions)[number]

export type Tool = 'select' | 'block' | 'arrow' | 'hand'

type Action = keyof typeof shortcuts
const bindings = new Map<string, Action>()
for (const action of Object.keys(shortcuts) as Action[]) {
  const [key, , alias] = shortcuts[action]
  bindings.set(key.toLowerCase(), action)
  if (alias) bindings.set(alias.toLowerCase(), action)
}

// macOS reports the shifted character (e.g. @ or _) in key. Prefer the
// physical key and accept both forms when code is absent or unidentified.
const shiftedZoom = new Map<string, ZoomAction>(
  (
    [
      ['fit', 'Digit1', '1', '!'],
      ['fitSelection', 'Digit2', '2', '@'],
      ['in', 'Equal', 'NumpadAdd', '=', '+'],
      ['out', 'Minus', 'NumpadSubtract', '-', '_'],
    ] as const
  ).flatMap(([action, ...keys]) => keys.map((key) => [key, action] as const)),
)

/** The panel owns text and Clear even during focus transfer from a block editor. */
export function inInstructions(target: EventTarget | null) {
  return target instanceof Element && !!target.closest('.board-instructions')
}

// Normalize platform aliases once. React Flow owns the two held modifiers
// (Shift for selection and Space for panning), which don't fire on keydown.
export function shortcutFor(event: KeyboardEvent, editing: boolean): Action | undefined {
  if (event.isComposing || event.defaultPrevented || event.altKey) return
  const typing =
    event.target instanceof HTMLElement &&
    (event.target.isContentEditable || event.target.matches('textarea, input, select'))
  if (typing && !editing) return
  let key = event.key.toLowerCase()
  if (event.metaKey || event.ctrlKey) {
    if (key === 'enter') key = '↵'
    key = `${event.shiftKey ? '⇧' : ''}⌘${key}`
  } else if (event.shiftKey && key === 'tab') {
    return
  } else if (event.shiftKey && key === '/') {
    key = '?'
  } else if (key === 'escape') {
    key = 'esc'
  } else if (key === 'backspace') {
    key = 'delete'
  } else if (event.shiftKey && !editing && !typing && !document.querySelector(':popover-open')) {
    const zoom = shiftedZoom.get(event.code) ?? shiftedZoom.get(key)
    if (zoom) return zoom
  }
  const action = bindings.get(key)
  if (
    action === 'fold' &&
    (event.shiftKey || event.repeat || typing || document.querySelector(':popover-open'))
  )
    return
  if (
    editing &&
    action !== 'run' &&
    action !== 'stop' &&
    action !== 'finish' &&
    action !== 'child' &&
    action !== 'preview' &&
    action !== 'fit' &&
    action !== 'resetZoom' &&
    action !== 'undo' &&
    action !== 'redo'
  )
    return
  return action
}
