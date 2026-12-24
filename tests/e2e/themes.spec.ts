/** Exercise the profile preference through both Electron and the visible toolbar. */
import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { dawn } from './dawn'
import { test } from './app'
import { themeButton, themeMenu, themeOption } from './theme'

test('named themes survive relaunch and native dark-to-dark changes', async ({ tangent }) => {
  mkdirSync(tangent.profile)
  const path = join(tangent.profile, 'theme.json')
  writeFileSync(path, '"catppuccin-mocha"\n')
  const { app, page } = await tangent.launch()
  expect(await themeMenu(app)).toEqual({
    source: 'dark',
    dark: true,
    checked: ['Catppuccin Mocha'],
  })
  expect(readFileSync(path, 'utf8')).toBe('"catppuccin-mocha"\n')
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(30, 30, 46)')
  await themeMenu(app, { select: 'Nord' })
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(46, 52, 64)')
  expect(readFileSync(path, 'utf8')).toBe('"nord"')
  await tangent.quit()
  const next = await tangent.launch()
  await expect(next.page.locator('body')).toHaveCSS('background-color', 'rgb(46, 52, 64)')
  expect((await themeMenu(next.app)).checked).toEqual(['Nord'])
})

test('selected paths, errors, code and agent marks use distinct inks without moving the board', async ({
  tangent,
}, info) => {
  const folder = dawn(tangent.boards)
  const file = join(tangent.boards, folder, 'board.json')
  const bytes = readFileSync(file, 'utf8')
  const { page, app } = await tangent.launch()
  const code = page.locator('.block code').first()
  await code.click()
  const selected = page.locator('.block[data-selected="true"]')
  await expect(selected).toContainText('marsh_0510_01')
  await page.mouse.move(100, 600)
  const layout = () =>
    page
      .locator('.block,.run-card,.group-card,.react-flow__viewport')
      .evaluateAll((nodes) =>
        nodes.map((node) => [
          node.getBoundingClientRect().toJSON(),
          getComputedStyle(node).transform,
        ]),
      )
  const before = await layout()
  for (const [label, accent, danger, ink] of [
    ['Light', '31, 79, 216', '176, 43, 57', '54, 67, 104'],
    ['Dark', '255, 176, 0', '255, 137, 148', '202, 216, 255'],
    ['Catppuccin Latte', '112, 45, 193', '182, 13, 55', '93, 48, 153'],
    ['Flexoki Light', '22, 100, 95', '175, 48, 41', '123, 57, 20'],
    ['Catppuccin Mocha', '203, 166, 247', '243, 139, 168', '180, 190, 254'],
    ['Nord', '152, 218, 230', '255, 165, 173', '182, 233, 243'],
    ['Flexoki Dark', '236, 163, 95', '249, 137, 122', '187, 220, 155'],
  ] as const) {
    await themeMenu(app, { select: label })
    await expect(selected).toHaveCSS('border-color', `rgb(${accent})`)
    await expect(selected).toHaveCSS('box-shadow', /0px 0px 0px 1px.*0px 0px 0px 5px/)
    await expect(page.locator('.on-path .react-flow__edge-path')).toHaveCSS(
      'stroke',
      `rgb(${accent})`,
    )
    await expect(page.locator('#active-head')).toHaveCSS('stroke', `rgb(${accent})`)
    await expect(page.locator('.run-card')).toHaveCSS('border-color', `rgb(${danger})`)
    await expect(page.locator('.run-error')).toHaveCSS('color', `rgb(${danger})`)
    await expect(page.locator('.run-card .agent strong')).toHaveCSS('color', `rgb(${danger})`)
    expect(
      await page
        .locator('.run-card .model-details strong')
        .evaluate((el) => getComputedStyle(el).color === getComputedStyle(document.body).color),
    ).toBe(true)
    await expect(code).toHaveCSS('color', `rgb(${ink})`)
    const marks = await page
      .locator('.block .agent, .run-card .agent')
      .evaluateAll((labels) =>
        labels.map((label) => getComputedStyle(label, '::before').backgroundColor),
      )
    expect(new Set(marks).size).toBe(3)
    expect(await layout()).toEqual(before)
    await page.screenshot({ path: info.outputPath(`${label.replaceAll(' ', '-')}.png`) })
  }
  await tangent.quit()
  expect(readFileSync(file, 'utf8')).toEqual(bytes)
})

// Independent reference values catch mismatches between the catalog, the native
// source and a palette with the correct ID but the wrong CSS.
const choices = [
  ['system', 'System', 'system'],
  ['light', 'Light', 'light', 'rgb(255, 255, 255)', 'rgb(17, 17, 17)'],
  ['dark', 'Dark', 'dark', 'rgb(11, 11, 12)', 'rgb(242, 242, 240)'],
  ['catppuccin-latte', 'Catppuccin Latte', 'light', 'rgb(239, 241, 245)', 'rgb(57, 59, 82)'],
  ['flexoki-light', 'Flexoki Light', 'light', 'rgb(255, 252, 240)', 'rgb(16, 15, 15)'],
  ['catppuccin-mocha', 'Catppuccin Mocha', 'dark', 'rgb(30, 30, 46)', 'rgb(205, 214, 244)'],
  ['nord', 'Nord', 'dark', 'rgb(46, 52, 64)', 'rgb(236, 239, 244)'],
  ['flexoki-dark', 'Flexoki Dark', 'dark', 'rgb(16, 15, 15)', 'rgb(230, 228, 217)'],
] as const

const [systemChoice, light, dark, latte, , , nord, flexokiDark] = choices

async function rendered(page: Page, choice: (typeof choices)[number], isDark: boolean) {
  const [id, label] = choice
  const palette = choice[0] === 'system' ? (isDark ? dark : light) : choice
  await expect(themeButton(page)).toHaveAccessibleName(
    id === 'system' ? `Theme · System (${palette[1]})` : `Theme · ${label}`,
  )
  await expect(page.locator('html')).toHaveAttribute('data-theme', id)
  await expect(page.locator('html')).toHaveCSS('color-scheme', palette[2])
  await expect(page.locator('body')).toHaveCSS('background-color', palette[3])
  await expect(page.locator('body')).toHaveCSS('color', palette[4])
}

test('startup accepts exact legacy and named strings without repairing damaged preferences', async ({
  tangent,
}) => {
  test.slow()
  mkdirSync(tangent.profile)
  const path = join(tangent.profile, 'theme.json')
  for (const saved of [
    undefined,
    '{',
    'null',
    '{"id":"light"}',
    '"NORD"',
    ...choices.map(([id]) => `"${id}"\n`),
  ]) {
    if (saved) writeFileSync(path, saved)
    const { app, page } = await tangent.launch()
    const choice = choices.find(([id]) => saved === `"${id}"\n`) ?? dark
    const native = await themeMenu(app)
    expect(native).toMatchObject({ source: choice[2], checked: [choice[1]] })
    await rendered(page, choice, native.dark)
    await tangent.quit()
    expect(existsSync(path) ? readFileSync(path, 'utf8') : undefined).toBe(saved)
  }
})

test('three passes through View and the picker keep swatches, checks, System and saved IDs in sync', async ({
  tangent,
}) => {
  const { app, page } = await tangent.launch()
  const button = themeButton(page)
  const menu = page.getByRole('menu', { name: 'Theme' })
  await button.click()
  const swatches = () =>
    menu
      .locator('[data-palette], i')
      .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).backgroundColor))
  const order = await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()
      ?.getMenuItemById('theme-system')
      ?.menu.items.map(({ label, type }) => [label, type]),
  )
  expect(order).toEqual(choices.map(([, label]) => [label, 'radio']))
  const samples = await swatches()
  expect(samples).toHaveLength(35)
  expect(samples.filter((_, i) => i % 5 === 0)).toEqual(choices.slice(1).map((choice) => choice[3]))
  expect(
    await menu.getByRole('menuitemradio').evaluateAll((items) => items.map((i) => i.ariaLabel)),
  ).toEqual(choices.map((choice) => choice[1]))
  for (let pass = 0; pass < 3; pass++) {
    for (const [index, choice] of choices.entries()) {
      const [id, label, source] = choice
      if ((pass + index) % 2) {
        await themeOption(page, label).click()
        await expect(menu).toBeHidden()
        await expect(page.locator('html')).toHaveAttribute('data-theme', id)
        await button.click()
      } else {
        await themeMenu(app, { select: label })
      }
      const native = await themeMenu(app)
      expect(native).toMatchObject({ source, checked: [label] })
      await rendered(page, choice, native.dark)
      await expect(menu.getByRole('menuitemradio', { checked: true })).toHaveAccessibleName(label)
      await expect(menu.locator('small')).toHaveText(
        id === 'system' ? (native.dark ? 'Dark' : 'Light') : 'macOS',
      )
      expect(await swatches()).toEqual(samples)
      expect(readFileSync(join(tangent.profile, 'theme.json'), 'utf8')).toBe(JSON.stringify(id))
    }
  }
  await button.click()
  await expect(menu).toBeHidden()
  const system = await themeMenu(app, { select: 'System' })
  const same = system.dark ? dark : light
  await rendered(page, systemChoice, system.dark)
  await button.click()
  await themeOption(page, same[1]).click()
  await rendered(page, same, system.dark)
  await themeMenu(app, { select: 'System' })
  await rendered(page, systemChoice, system.dark)
  await page.evaluate(() =>
    Promise.all(
      (['light', 'catppuccin-mocha', 'nord', 'flexoki-dark'] as const).map((id) =>
        window.tangent.setTheme(id),
      ),
    ),
  )
  await rendered(page, flexokiDark, true)
  await page.reload()
  await rendered(page, flexokiDark, true)
  await page.getByRole('button', { name: /New board/ }).click()
  await expect(page.locator('.board-row')).toHaveCount(2)
  await rendered(page, flexokiDark, true)
  const rename = page.getByLabel('Board name')
  await rename.fill('Field notes')
  await button.click()
  await themeOption(page, 'Nord').click()
  await expect(rename).toBeFocused()
  await page.keyboard.type(' II')
  await rename.press('Enter')
  await expect(page.locator('header h1')).toHaveText('Field notes II')
})

test('System follows both media resolutions and fixed palettes ignore them', async ({
  tangent,
}) => {
  const { page, app } = await tangent.launch()
  for (const choice of [systemChoice, nord, systemChoice]) {
    await themeMenu(app, { select: choice[1] })
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await rendered(page, choice, colorScheme === 'dark')
      expect((await themeMenu(app)).checked).toEqual([choice[1]])
      expect(readFileSync(join(tangent.profile, 'theme.json'), 'utf8')).toBe(
        JSON.stringify(choice[0]),
      )
    }
  }
  await page.emulateMedia({ colorScheme: null })
  await rendered(page, systemChoice, (await themeMenu(app)).dark)
})

// These inset rings touch the button fill on both sides. Compare the two
// rendered, opaque sRGB colors directly, without rounding the contrast ratio.
function luminance(color: string) {
  const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color)
  if (!match) throw new Error(`Expected opaque RGB, got ${color}`)
  function linear(channel: string) {
    const value = Number(channel) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  const [, red = '', green = '', blue = ''] = match
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
}

for (const name of ['Save', 'Back up and reset']) {
  test(`Settings keyboard focus contrasts with the ${name} button in every palette`, async ({
    tangent,
  }) => {
    if (name === 'Back up and reset') {
      mkdirSync(tangent.profile)
      writeFileSync(join(tangent.profile, 'agents.json'), '{broken')
    }
    const { page, app } = await tangent.launch('no-ark')
    await themeButton(page).waitFor()
    await page.keyboard.press('Meta+,')
    const action = page.getByRole('button', { name, exact: true })
    for (const [id, label] of choices) {
      await themeMenu(app, { select: label })
      for (const scheme of id === 'system' ? (['light', 'dark'] as const) : [null]) {
        await page.emulateMedia({ colorScheme: scheme })
        await expect(page.locator('html')).toHaveAttribute('data-palette', scheme ?? id)
        await page.getByRole('button', { name: 'Cancel', exact: true }).press('Tab')
        const { visible, width, offset, ring, fill } = await action.evaluate((button) => {
          const style = getComputedStyle(button)
          return {
            visible: button.matches(':focus-visible') && style.outlineStyle === 'solid',
            width: parseFloat(style.outlineWidth),
            offset: parseFloat(style.outlineOffset),
            ring: style.outlineColor,
            fill: style.backgroundColor,
          }
        })
        expect(visible).toBe(true)
        expect(width).toBeGreaterThan(0)
        expect(offset).toBeLessThanOrEqual(-width)
        const a = luminance(ring)
        const b = luminance(fill)
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
        expect(ratio, `${label} ${scheme ?? ''} · ${ring} on ${fill}`).toBeGreaterThanOrEqual(3)
      }
    }
  })
}

test('bad IPC and failed writes cannot replace the committed theme in either menu', async ({
  tangent,
}) => {
  const { page, app } = await tangent.launch()
  const path = join(tangent.profile, 'theme.json')
  await themeMenu(app, { select: 'Nord' })
  await rendered(page, nord, true)
  const reports = await app.evaluateHandle(({ dialog }) => {
    const titles: string[] = []
    dialog.showErrorBox = (title) => {
      titles.push(title)
    }
    return titles
  })
  mkdirSync(`${path}.tmp`)
  await expect(page.evaluate(() => window.tangent.setTheme('paper' as never))).rejects.toThrow(
    /Unknown theme/,
  )
  await page.evaluate(() => window.tangent.setTheme('nord'))
  expect(await reports.jsonValue()).toEqual([])
  await themeMenu(app, { select: 'Flexoki Dark' })
  for (const attempts of [1, 2]) {
    if (attempts === 2) {
      await themeButton(page).click()
      await themeOption(page, 'Catppuccin Latte').click()
    }
    await expect
      .poll(() => reports.jsonValue())
      .toEqual(Array(attempts).fill('Could not save the theme'))
    expect(readFileSync(path, 'utf8')).toBe('"nord"')
    expect(await themeMenu(app)).toEqual({ source: 'dark', dark: true, checked: ['Nord'] })
    await rendered(page, nord, true)
    await expect(page.getByRole('alert')).toHaveCount(0)
  }
  rmdirSync(`${path}.tmp`)
  await themeButton(page).click()
  await expect(themeOption(page, 'Nord')).toBeChecked()
  await themeOption(page, 'Catppuccin Latte').click()
  await rendered(page, latte, false)
  expect(readFileSync(path, 'utf8')).toBe('"catppuccin-latte"')
})

test('the menu owns navigation, leaving selection and canvas shortcuts intact', async ({
  tangent,
}, info) => {
  dawn(tangent.boards)
  const { page } = await tangent.launch()
  const button = themeButton(page)
  const zoom = page.getByLabel('Zoom')
  const selected = page.locator('.block[data-selected="true"]')
  await page.getByText('Listening posts', { exact: true }).click()
  await button.focus()
  await page.keyboard.press('Tab')
  await expect(zoom).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('ArrowUp')
  await expect(themeOption(page, 'Dark')).toBeFocused()
  for (const [key, label] of [
    ['Home', 'System'],
    ['ArrowUp', 'Flexoki Dark'],
    ['ArrowDown', 'System'],
    ['End', 'Flexoki Dark'],
    ['c', 'Catppuccin Latte'],
    ['c', 'Catppuccin Mocha'],
    ['Delete', 'Catppuccin Mocha'],
    ['n', 'Nord'],
  ] as const) {
    await page.keyboard.press(key)
    await expect(themeOption(page, label)).toBeFocused()
  }
  await themeOption(page, 'Light').hover()
  await expect(themeOption(page, 'Nord')).toHaveCSS('outline-style', 'solid')
  await expect(themeOption(page, 'Dark')).toBeChecked()
  await page.screenshot({ path: info.outputPath('keyboard.png') })
  await page.keyboard.press('Space')
  await expect(button).toHaveAccessibleName('Theme · Nord')
  await expect(button).toBeFocused()
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  for (const key of ['Escape', 'Tab', 'Shift+Tab']) {
    await button.press('ArrowDown')
    await expect(themeOption(page, 'Nord')).toBeFocused()
    await page.keyboard.press('Home')
    await page.keyboard.press(key)
    await expect(button).toHaveAttribute('aria-expanded', 'false')
    const next = key === 'Escape' ? button : key === 'Tab' ? zoom : page.locator('header .arrange')
    await expect(next).toBeFocused()
  }
  await button.press('Enter')
  await expect(themeOption(page, 'Nord')).toBeFocused()
  await zoom.click()
  await expect(zoom).toBeFocused()
  await expect(page.locator('.zoom-menu')).toBeVisible()
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await button.click()
  await expect(page.locator('.zoom-menu')).toBeHidden()
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  await page.mouse.click(100, 470)
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await expect(selected).toContainText('Listening posts')
  await expect(page.getByRole('button', { name: 'Select', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Block text')).toBeFocused()
})

test('pointer use keeps a live editor, selection range and scroll, including Escape and typing', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await page.getByLabel('Path panel').click()
  await page.mouse.dblclick(410, 190)
  const block = page.getByLabel('Block text')
  const instructions = page.getByLabel('Board instructions', { exact: true })
  for (const field of [block, instructions]) {
    const value = field === block ? 'Alpha beta' : 'Alpha beta\n'.repeat(18)
    await field.fill(value)
    const original = await field.evaluateHandle((el: HTMLTextAreaElement) => {
      el.setSelectionRange(2, 7, 'backward')
      el.scrollTop = 40
      el.addEventListener(
        'blur',
        () => {
          el.dataset.blurred = 'yes'
        },
        { once: true },
      )
      return el
    })
    const read = () =>
      original.evaluate((el) => ({
        active: el === document.activeElement,
        start: el.selectionStart,
        end: el.selectionEnd,
        direction: el.selectionDirection,
        scroll: el.scrollTop,
        blurred: !!el.dataset.blurred,
      }))
    const before = await read()
    const button = themeButton(page)
    await button.click()
    await page.getByRole('menu', { name: 'Theme' }).click({ position: { x: 3, y: 3 } })
    await themeOption(page, field === block ? 'Nord' : 'Flexoki Light').click()
    expect(await read()).toEqual(before)
    await button.click()
    await field.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
    await expect(button).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Escape')
    await expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(await read()).toEqual(before)
    await button.click()
    await page.keyboard.type('c')
    await expect(button).toHaveAttribute('aria-expanded', 'false')
    await expect(field).toHaveValue(`Alc${value.slice(7)}`)
    await expect(field).toBeFocused()
  }
})

test('the picker stays inside the header across resize and Path at minimum size', async ({
  tangent,
}, info) => {
  dawn(tangent.boards)
  const { page, app } = await tangent.launch()
  const button = themeButton(page)
  const menu = page.getByRole('menu', { name: 'Theme' })
  await themeMenu(app, { select: 'Catppuccin Mocha' })
  const check = async (name: string) => {
    await expect(menu).toBeVisible()
    await expect
      .poll(() =>
        menu.evaluate((el) => {
          const header = el.closest('header')?.getBoundingClientRect()
          const box = el.getBoundingClientRect()
          return (
            !!header &&
            box.left >= header.left + 4 &&
            box.right <= header.right - 4 &&
            box.bottom < innerHeight &&
            box.width === 256 &&
            box.height === 302 &&
            [el, ...el.querySelectorAll('button')].every(
              (row) => row.scrollWidth <= row.clientWidth && row.scrollHeight <= row.clientHeight,
            )
          )
        }),
      )
      .toBe(true)
    await expect(menu.getByRole('menuitemradio')).toHaveCount(8)
    await page.mouse.move(120, 280)
    await page.screenshot({ path: info.outputPath(`${name}.png`), scale: 'css' })
  }
  await button.click()
  await check('wide')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(840, 520))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(840)
  await check('compact')
  await page.getByLabel('Path panel').click()
  await themeMenu(app, { select: 'Catppuccin Latte' })
  await button.click()
  await check('compact-path')
  await themeOption(page, 'Flexoki Dark').click()
  await rendered(page, flexokiDark, true)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1440)
  await button.click()
  await check('wide-path')
})

test('a theme change preserves a pending run, its editor and the resulting answer', async ({
  tangent,
}, info) => {
  const { page } = await tangent.launch()
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await page.mouse.dblclick(460, 155)
  const field = page.getByLabel('Block text')
  await field.fill('Describe the morning light')
  await field.press('Escape')
  const run = page.locator('.run-bar .run')
  await run.hover()
  await expect(run.locator('span')).toHaveCSS('color', 'rgb(11, 11, 12)')
  await run.click()
  const card = page.locator('.run-card')
  await expect(card).toBeVisible()
  const id = tangent.read().runs[0]?.id
  await page.mouse.dblclick(850, 175)
  await field.fill('Separate draft')
  await themeButton(page).click()
  await themeOption(page, 'Flexoki Light').click()
  await expect(field).toBeFocused()
  await expect(card.locator('time')).toHaveCSS('color', 'rgb(22, 100, 95)')
  await expect(page.locator('.stop-all span')).toHaveCSS('opacity', '1')
  await page.screenshot({ path: info.outputPath('running.png'), scale: 'css' })
  await expect(page.locator('.block[data-author="ai"]')).toContainText('scripted Claude reply')
  await expect(field).toHaveValue('Separate draft')
  await expect.poll(() => tangent.read().runs).toMatchObject([{ id, status: 'done' }])
})

test('a pending startup snapshot cannot lose File commands or replace a newer View selection', async ({
  tangent,
}) => {
  const { app, page } = await tangent.launch()
  await expect(themeButton(page)).toBeVisible()
  // Hold the initial read across did-finish-load. New Board can arrive here
  // when the File menu opens a window on macOS.
  const release = await app.evaluateHandle(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents
    if (!contents) throw new Error('Missing window')
    let resume: () => void
    const promise = new Promise<string>((resolve) => {
      resume = () => resolve('dark')
    })
    contents.ipc.removeHandler('theme:get')
    contents.ipc.handle('theme:get', async () => ({ value: await promise }))
    return () => resume()
  })
  await page.reload()
  await app.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu()?.items.find((item) => item.label === 'File')
    file?.submenu?.items.find((item) => item.label === 'New Board')?.click()
  })
  await themeMenu(app, { select: 'Nord' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'nord')
  await release.evaluate((resume) => resume())
  await expect(themeButton(page)).toHaveAccessibleName('Theme · Nord')
  await expect(page.getByLabel('Board name')).toBeFocused()
  await expect(page.locator('.board-row')).toHaveCount(2)
})
