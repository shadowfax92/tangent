/** Toolbar view of the app preference. The native auto popover owns dismissal
 * and the top layer. Only keyboard use transfers focus into its radio list. */
import { type MouseEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { snapshot, subscribe } from '../appearance'
import { themes } from '../themes'

// Blurring commits a block edit or a rename. Suppress focus on both the
// trigger and the entire popup (including its gaps), leaving clicks intact.
function preserveEditor(event: MouseEvent) {
  if (event.button === 0) event.preventDefault()
}

function dismiss(menu: HTMLElement, trigger: HTMLButtonElement, tab = false) {
  const restore = tab || menu.contains(document.activeElement)
  menu.hidePopover()
  if (restore) trigger.focus({ preventScroll: true })
}

function navigate(event: KeyboardEvent, menu: HTMLElement, trigger: HTMLButtonElement) {
  if (event.isComposing || document.querySelector('dialog[open]')) return
  const { key, target } = event
  if (
    key !== 'Escape' &&
    target instanceof HTMLElement &&
    target.matches('textarea, input, select, [contenteditable]')
  ) {
    // Let the original event continue to the field exactly once.
    if (!['Shift', 'Meta', 'Control', 'Alt'].includes(key)) menu.hidePopover()
    return
  }
  if (event.altKey || event.metaKey || event.ctrlKey) return
  // Block canvas shortcuts (including Delete and Space) before they see
  // the event. Tab still follows the natural order starting at the trigger.
  event.stopPropagation()
  if (key !== 'Tab') event.preventDefault()
  if (key === 'Escape' || key === 'Tab') {
    dismiss(menu, trigger, key === 'Tab')
    return
  }
  const rows = Array.from(menu.querySelectorAll('button'))
  const index = target instanceof HTMLButtonElement ? rows.indexOf(target) : -1
  const start =
    index < 0 ? rows.findIndex((row) => row.getAttribute('aria-checked') === 'true') : index
  const at = (n: number) => rows[(n + rows.length) % rows.length]
  if (key === 'Enter' || key === ' ') {
    if (!event.repeat) at(start)?.click()
  } else if (key === 'ArrowDown') at(start + 1)?.focus()
  else if (key === 'ArrowUp') at(start - 1)?.focus()
  else if (key === 'Home') rows[0]?.focus()
  else if (key === 'End') rows.at(-1)?.focus()
  else if (key.length === 1) {
    for (let n = 1; n <= rows.length; n++) {
      const row = at(start + n)
      if (row?.textContent.toLowerCase().startsWith(key.toLowerCase())) {
        row.focus()
        break
      }
    }
  }
}

export function ThemePicker() {
  const { theme, palette } = useSyncExternalStore(subscribe, snapshot)
  const system = theme.id === 'system'
  const name = system ? `Theme · System (${palette.label})` : `Theme · ${theme.label}`
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const keyboard = useRef(false)
  const [open, setOpen] = useState(false)

  useLayoutEffect(() => {
    const button = trigger.current
    const popup = menu.current
    const header = button?.closest('header')
    if (!open || !button || !popup || !header) return

    // The Path column can move the button without a window resize. Pass
    // viewport coordinates to CSS so the top layer stays inside the header.
    const position = () => {
      const anchor = button.getBoundingClientRect()
      const bounds = header.getBoundingClientRect()
      popup.style.setProperty('--anchor-x', `${anchor.left + anchor.width / 2}px`)
      popup.style.setProperty('--anchor-y', `${anchor.bottom}px`)
      popup.style.setProperty('--header-left', `${bounds.left}px`)
      popup.style.setProperty('--header-right', `${bounds.right}px`)
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(header)
    observer.observe(button)
    const handle = (event: KeyboardEvent) => navigate(event, popup, button)
    window.addEventListener('keydown', handle, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('keydown', handle, true)
    }
  }, [open])

  return (
    <>
      <button
        ref={trigger}
        type="button"
        title={name}
        aria-label={name}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="theme-menu"
        popoverTarget="theme-menu"
        onMouseDown={preserveEditor}
        onClick={(event) => {
          keyboard.current = event.detail === 0
        }}
        onKeyDown={(event) => {
          // Space activates a native button on release. Don't start a canvas
          // pan in the interval before the menu's capture listener exists.
          if (event.key === ' ') event.stopPropagation()
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            keyboard.current = true
            menu.current?.showPopover()
          }
        }}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 1.6a6.4 6.4 0 1 0 0 12.8c1.4 0 2-.9 1.4-2.1-.5-1 .1-2 1.2-2h1.2c1.9 0 2.7-1.1 2.6-2.7A6.5 6.5 0 0 0 8 1.6Z" />
          <path strokeWidth="2.1" d="M4.4 7.7h.01M6.8 5h.01M10.6 5.7h.01" />
        </svg>
      </button>
      <div
        ref={menu}
        id="theme-menu"
        role="menu"
        aria-label="Theme"
        popover="auto"
        onBeforeToggle={(event) => setOpen(event.newState === 'open')}
        onToggle={(event) => {
          // beforetoggle can run while the popup is still display:none.
          if (
            event.newState === 'open' &&
            keyboard.current &&
            !event.currentTarget.contains(document.activeElement)
          )
            event.currentTarget.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus()
        }}
        onMouseDown={preserveEditor}
      >
        {themes.map(({ id, label, source }) => (
          <button
            key={id}
            type="button"
            role="menuitemradio"
            aria-label={label}
            aria-checked={id === theme.id}
            data-section={id === source ? 'stock' : source}
            tabIndex={-1}
            onClick={() => {
              if (menu.current && trigger.current) dismiss(menu.current, trigger.current)
              // Main reports save failures. Only its committed event repaints us.
              void window.tangent.setTheme(id).catch(() => {})
            }}
          >
            {id === 'system' ? (
              <span aria-hidden="true">
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <rect x="1.5" y="2" width="13" height="9" rx="1.5" />
                  <path d="M8 11v3m-3 0h6" />
                </svg>
              </span>
            ) : (
              <span aria-hidden="true" data-palette={id}>
                <i />
                <i />
                <i />
                <i />
              </span>
            )}
            {label}
            {id === 'system' && <small>{system ? palette.label : 'macOS'}</small>}
            {id === theme.id && (
              <svg className="tick" aria-hidden="true" viewBox="0 0 16 16">
                <path d="m3 8 3.5 3.5L13 4.5" />
              </svg>
            )}
          </button>
        ))}
      </div>
    </>
  )
}
