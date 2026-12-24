/** Stable profile IDs in display order for the View menu and toolbar. Only
 * the native source is shared with Electron. Palette values live in theme.css. */
export const light = { id: 'light', label: 'Light', source: 'light' } as const
export const dark = { id: 'dark', label: 'Dark', source: 'dark' } as const

export const themes = [
  { id: 'system', label: 'System', source: 'system' },
  light,
  dark,
  { id: 'catppuccin-latte', label: 'Catppuccin Latte', source: 'light' },
  { id: 'flexoki-light', label: 'Flexoki Light', source: 'light' },
  { id: 'catppuccin-mocha', label: 'Catppuccin Mocha', source: 'dark' },
  { id: 'nord', label: 'Nord', source: 'dark' },
  { id: 'flexoki-dark', label: 'Flexoki Dark', source: 'dark' },
] as const

export type ThemeId = (typeof themes)[number]['id']

export function findTheme(id: unknown) {
  return themes.find((theme) => theme.id === id)
}
