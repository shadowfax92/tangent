/** Drive the same View radios that macOS exposes, including their native check behavior. */
import type { ElectronApplication, Page } from '@playwright/test'

export const themeButton = (page: Page) => page.getByRole('button', { name: /^Theme · / })
export const themeOption = (page: Page, name: string) =>
  page.getByRole('menuitemradio', { name, exact: true })

export async function themeMenu(app: ElectronApplication, action?: { select: string }) {
  return app.evaluate(({ Menu, nativeTheme }, label) => {
    const view = Menu.getApplicationMenu()?.items.find((item) => item.label === 'View')
    const menu = view?.submenu?.items.find((item) => item.label === 'Theme')?.submenu
    if (!menu) throw new Error('Missing Theme menu')
    if (label) {
      const item = menu.items.find((item) => item.label === label)
      if (item?.type !== 'radio') throw new Error(`Missing theme ${label}`)
      item.click()
    }
    return {
      source: nativeTheme.themeSource,
      dark: nativeTheme.shouldUseDarkColors,
      checked: menu.items.filter((item) => item.checked).map((item) => item.label),
    }
  }, action?.select)
}
