/** Main keeps the app preference alive even when the last Mac window closes. */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dialog, Menu, type MenuItemConstructorOptions, nativeTheme } from 'electron'
import { dark, findTheme, type ThemeId, themes } from './themes'

function readTheme(path: string) {
  try {
    return findTheme(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    // Leave missing or damaged preferences alone until the user makes a choice.
    return undefined
  }
}

function check(id: ThemeId) {
  const item = Menu.getApplicationMenu()?.getMenuItemById(`theme-${id}`)
  if (item) item.checked = true
}

export function loadTheme(profile: string, publish: (id: ThemeId) => void) {
  const path = join(profile, 'theme.json')
  let current = readTheme(path) ?? dark
  nativeTheme.themeSource = current.source

  function select(id: unknown) {
    const next = findTheme(id)
    if (!next) throw new Error('Unknown theme.')
    if (next.id === current.id) return

    // Serialize menu clicks and IPC requests at a single atomic rename. A native
    // radio can already be checked when its callback runs, so restore it by ID.
    try {
      writeFileSync(`${path}.tmp`, JSON.stringify(next.id))
      renameSync(`${path}.tmp`, path)
    } catch (error) {
      check(current.id)
      dialog.showErrorBox('Could not save the theme', String(error))
      return
    }
    current = next
    if (nativeTheme.themeSource !== next.source) nativeTheme.themeSource = next.source
    check(next.id)
    // Two dark palettes share a media query. Publish every committed ID even
    // when the native source did not change. Window lifetime cannot undo a save.
    publish(next.id)
  }

  const menu: MenuItemConstructorOptions = {
    label: 'Theme',
    submenu: themes.map(({ id, label }) => ({
      id: `theme-${id}`,
      type: 'radio',
      label,
      checked: id === current.id,
      click: () => select(id),
    })),
  }
  return { menu, get: () => current.id, select }
}
