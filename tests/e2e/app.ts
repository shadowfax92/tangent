/** Isolated launch harness shared by development and packaged application tests. */
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test as base, expect, type ElectronApplication, type Page } from '@playwright/test'
import { parse, type Board } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'

type Tangent = {
  profile: string
  boards: string
  launch: (scenario?: string) => Promise<{ app: ElectronApplication; page: Page }>
  quit: () => Promise<void>
  read: () => ReturnType<typeof parse>
}

export const test = base.extend<{ tangent: Tangent }>({
  tangent: async ({ playwright }, use) => {
    const root = mkdtempSync(join(tmpdir(), 'tangent-e2e-'))
    const boards = join(root, 'boards')
    const profile = join(root, 'profile')
    const executablePath = process.env.TANGENT_EXECUTABLE
    let running: ElectronApplication | undefined
    const errors: Error[] = []
    async function quit() {
      await running?.close()
      running = undefined
    }
    async function launch(scenario = '') {
      if (running) throw new Error('Quit before relaunching')
      const app = await playwright._electron.launch({
        executablePath,
        args: executablePath ? [] : ['.'],
        env: {
          ...process.env,
          TANGENT_HOME: boards,
          TANGENT_USER_DATA: profile,
          TANGENT_HIDDEN: '1',
          TANGENT_FAKE_AGENTS: '1',
          TANGENT_FAKE_SCENARIO: scenario,
        },
      })
      running = app
      const page = await app.firstWindow()
      // Let Electron's native View menu drive prefers-color-scheme during tests.
      await page.emulateMedia({ colorScheme: null })
      page.on('console', (message) => {
        if (message.text().startsWith('RF ')) errors.push(new Error(message.text()))
      })
      page.on('pageerror', (error) => errors.push(error))
      expect(
        await app.evaluate(({ app, BrowserWindow }) => ({
          hidden: BrowserWindow.getAllWindows().every(
            (win) => !win.isVisible() && !win.isFocused(),
          ),
          profile: app.getPath('userData'),
          packaged: app.isPackaged,
        })),
      ).toEqual({ hidden: true, profile, packaged: !!executablePath })
      return { app, page }
    }
    function read() {
      const entries = readdirSync(boards)
      expect(entries).toHaveLength(1)
      return parse(readFileSync(join(boards, entries[0] ?? '', 'board.json'), 'utf8'))
    }
    try {
      await use({ profile, boards, launch, quit, read })
      expect(errors).toEqual([])
    } finally {
      await quit()
      rmSync(root, { recursive: true, force: true })
    }
  },
})

export async function drag(page: Page, x: number, y: number, dx: number, dy: number) {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 8 })
  await page.mouse.up()
}

export function seed(root: string, board: Board) {
  const store = new BoardStore(root, (error) => {
    throw error
  })
  const initial = store.load()
  // The store takes titles from the sidebar, even when loading a synthetic canvas.
  store.rename(initial.id, board.title)
  store.save({ ...board, id: initial.id })
  store.flush()
  return store.snapshot(initial.id).directory
}

/** A 96px square, for tests that need a real imported file. */
export async function importImage(store: BoardStore, boardId: string) {
  const image = await store.importFile(boardId, {
    name: 'plot.svg',
    mediaType: 'image/svg+xml',
    bytes: new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="blue"/></svg>',
    ),
  })
  if (!image) throw Error('Missing image')
  return image
}

// Exercise the real bridge without touching the system clipboard. Discard the
// previous value before each click so a delayed write cannot pass a later check.
export async function copyPath(page: Page, app: ElectronApplication) {
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = async (value) => {
      process.env.TANGENT_TEST_COPY = value
    }
    delete process.env.TANGENT_TEST_COPY
  })
  const panel = page.getByRole('complementary', { name: 'What the agent gets' })
  if (!(await panel.isVisible())) await page.keyboard.press('p')
  await panel.getByRole('button', { name: 'Copy as JSON' }).click()
  await expect.poll(() => app.evaluate(() => process.env.TANGENT_TEST_COPY)).toBeTruthy()
  return app.evaluate(() => process.env.TANGENT_TEST_COPY)
}
