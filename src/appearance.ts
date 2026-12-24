/** One committed appearance per renderer document. Board switches replace the
 * canvas, so the root palette and System listener live outside the React tree. */
import { dark, findTheme, light, type ThemeId } from './themes'

const prefersDark = window.matchMedia('(prefers-color-scheme: dark)')
const listeners = new Set<() => void>()

function resolve(id: ThemeId) {
  const theme = findTheme(id) ?? dark
  const palette = theme.id === 'system' ? (prefersDark.matches ? dark : light) : theme
  return { theme, palette }
}

let current = resolve('dark')

function apply(id: ThemeId) {
  current = resolve(id)
  const { theme, palette } = current
  const root = document.documentElement
  root.dataset.theme = theme.id
  root.dataset.palette = palette.id
  root.dataset.base = palette.source
  for (const update of listeners) update()
}

export function snapshot() {
  return current
}

export function subscribe(update: () => void) {
  listeners.add(update)
  return () => listeners.delete(update)
}

export async function startAppearance() {
  // A View menu click can overtake the initial IPC reply. Install the listener
  // first and never replace a newer notification with the startup snapshot.
  let changed = false
  const unsubscribe = window.tangent.onTheme((id) => {
    changed = true
    apply(id)
  })
  function systemChanged() {
    if (current.theme.id === 'system') apply('system')
  }
  prefersDark.addEventListener('change', systemChanged)
  window.addEventListener(
    'pagehide',
    () => {
      unsubscribe()
      prefersDark.removeEventListener('change', systemChanged)
    },
    { once: true },
  )
  const id = await window.tangent.getTheme().catch(() => 'dark' as const)
  if (!changed) apply(id)
}
