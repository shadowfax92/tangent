/** Multi-board flows use the real preload, store and files with isolated OS interactions. */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { parse } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'
import { note } from '../fixtures'
import { test } from './app'

function board(page: Page, title: string) {
  return page.getByRole('button', { name: title, exact: true })
}

async function nameBoard(page: Page, title: string) {
  const name = page.getByRole('textbox', { name: 'Board name' })
  await expect(name).toBeFocused()
  await page.keyboard.type(title)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title)
}

async function addBlock(page: Page, text: string) {
  // Wait for the renderer to resume input after any native sheet closes.
  await page.getByRole('region', { name: 'Canvas' }).dblclick({ position: { x: 324, y: 262 } })
  const field = page.getByRole('textbox', { name: 'Block text' })
  await expect(field).toBeFocused()
  await field.fill(text)
}

async function settings(page: Page, title: string) {
  await board(page, title).hover()
  await board(page, `Settings for ${title}`).click()
  await expect(page.getByText('Works in', { exact: true })).toBeVisible()
}

test('two new boards keep edits and their own views across switches and relaunch', async ({
  tangent,
}, info) => {
  const { page } = await tangent.launch()
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await page.getByRole('button', { name: 'New board' }).click()
  await nameBoard(page, 'What is life?')
  await page.mouse.move(650, 410)
  await page.mouse.wheel(36, 48)
  await page.keyboard.down('Meta')
  await page.mouse.wheel(0, -100)
  await page.keyboard.up('Meta')
  const zoom = page.getByLabel('Zoom')
  await expect(zoom).not.toHaveText('100%')
  const magnified = await zoom.innerText()
  await addBlock(page, 'Is a virus alive?')
  // Switch during the 250 ms debounce with the editor still focused.
  await page.keyboard.press('Meta+n')
  await nameBoard(page, 'Pricing page ideas')
  await expect(zoom).toHaveText('100%')
  await expect(page.locator('.block')).toHaveCount(0)
  await addBlock(page, 'Compare tiers')
  await board(page, 'What is life?').click()
  await expect(page.locator('.block')).toHaveText('Is a virus alive?')
  await expect(zoom).toHaveText(magnified)
  const bounds = await page.locator('.block').boundingBox()
  expect(bounds?.x).toBeCloseTo(540, 0)
  expect(bounds?.y).toBeCloseTo(310, 0)
  await page.keyboard.press('Meta+z')
  await expect(page.locator('.block')).toHaveText('Is a virus alive?')
  await expect(page.locator('.board-name span')).toHaveText([
    'Pricing page ideas',
    'What is life?',
    'Untitled',
  ])
  await expect(page.locator('[aria-current="page"]')).toContainText('What is life?')
  await page.mouse.move(680, 760)
  await page.screenshot({ path: info.outputPath('boards.png') })
  await tangent.quit()

  const restarted = (await tangent.launch()).page
  await expect(restarted.locator('[aria-current="page"]')).toContainText('What is life?')
  await expect(restarted.locator('.block')).toHaveText('Is a virus alive?')
  await expect(restarted.getByLabel('Zoom')).toHaveText(magnified)
  await board(restarted, 'Pricing page ideas').click()
  await expect(restarted.locator('.block')).toHaveText('Compare tiers')
  await expect(restarted.getByLabel('Zoom')).toHaveText('100%')
  expect(readdirSync(tangent.boards)).toHaveLength(3)
})

test('More is local to one block and board folder until quit, without editing either board', async ({
  tangent,
}) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const original = store.create()
  const long = { ...note, text: 'Look again.\n'.repeat(20), x: 80, y: 100 }
  original.blocks = [long, { ...long, id: 'reply', author: 'ai', x: 420 }]
  store.save(original)
  store.flush()
  // A restored folder keeps the original document ID and every block ID.
  cpSync(store.directory(original.id), join(tangent.boards, 'copy'), { recursive: true })
  store.rename('copy', 'Copy')
  const copy = store.load('copy')

  const { page } = await tangent.launch()
  await board(page, original.title).click()
  await expect(page.locator('h1')).toHaveText(original.title)
  const question = page.locator('[data-id="question"] .more')
  const reply = page.locator('[data-id="reply"]')
  await reply.locator('.more').click()
  await expect(question).toBeVisible()
  await expect(reply.locator('.text')).toHaveAttribute('data-expanded', 'true')

  await board(page, 'Copy').click()
  await expect(page.locator('h1')).toHaveText('Copy')
  await expect(reply.locator('.more')).toBeVisible()
  await question.click()
  await board(page, original.title).click()
  await expect(page.locator('h1')).toHaveText(original.title)
  await expect(question).toBeVisible()
  await expect(reply.locator('.text')).toHaveAttribute('data-expanded', 'true')
  await question.click()
  await expect(page.locator('.react-flow__node .more')).toHaveCount(0)

  // Return mid-answer. Its first line and even the entire clipped preview
  // sit above the canvas, but the final lines should still be on screen.
  await page.mouse.move(600, 370)
  await page.mouse.wheel(0, 400)
  await expect.poll(async () => (await reply.boundingBox())?.y).toBeLessThan(-200)
  const tail = await reply.boundingBox()
  await board(page, 'Copy').click()
  await expect(page.locator('h1')).toHaveText('Copy')
  await expect(reply.locator('.more')).toBeVisible()
  await board(page, original.title).click()
  await expect(page.locator('h1')).toHaveText(original.title)
  await expect.poll(() => reply.boundingBox()).toEqual(tail)
  await page.mouse.move(600, 370)
  await page.mouse.wheel(0, -400)
  await expect.poll(async () => (await reply.boundingBox())?.y).toBeGreaterThan(100)
  await tangent.quit()
  expect(store.load(original.id)).toEqual(original)
  expect(store.load('copy')).toEqual(copy)

  const next = await tangent.launch()
  await expect(next.page.locator('h1')).toHaveText(original.title)
  await expect(next.page.locator('.more')).toHaveCount(2)
})

test('File menu creates a named board, double-click renames without moving it and Escape cancels', async ({
  tangent,
}) => {
  const { page, app } = await tangent.launch()
  await expect(board(page, 'Untitled')).toBeVisible()
  await app.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu()?.items.find((item) => item.label === 'File')
    const item = file?.submenu?.items.find((item) => item.label === 'New Board')
    if (item?.accelerator !== 'CmdOrCtrl+N') throw new Error('Missing New Board shortcut')
    item.click()
  })
  await nameBoard(page, 'Notes on Popper')
  const path = readdirSync(tangent.boards)
    .map((name) => join(tangent.boards, name, 'board.json'))
    .find((path) => parse(readFileSync(path, 'utf8')).title === 'Notes on Popper')
  if (!path) throw new Error('Missing new board')
  const original = parse(readFileSync(path, 'utf8'))
  await board(page, 'Untitled').click()
  await expect(page.locator('h1')).toHaveText('Untitled')
  await board(page, 'Notes on Popper').dblclick()
  await nameBoard(page, 'A / B')
  expect(parse(readFileSync(path, 'utf8'))).toEqual({ ...original, title: 'A / B' })
  await board(page, 'A / B').dblclick()
  await page.getByLabel('Board name').fill('Discarded')
  await page.keyboard.press('Escape')
  await expect(board(page, 'A / B')).toBeVisible()
  await addBlock(page, 'A new idea')
  await tangent.quit()
  expect(parse(readFileSync(path, 'utf8')).title).toBe('A / B')
})

test('settings choose and reset workdir and reveal the board itself in Finder', async ({
  tangent,
}, info) => {
  const { page, app } = await tangent.launch()
  await expect(board(page, 'Untitled')).toBeVisible()
  const folder = join(tangent.boards, tangent.read().id)
  const repo = join(dirname(tangent.boards), 'project')
  mkdirSync(repo)
  await app.evaluate(
    ({ dialog, shell }, { folder, repo }) => {
      Object.assign(dialog, {
        showOpenDialog: async (_win: unknown, options: Electron.OpenDialogOptions) => {
          if (options.properties?.[0] !== 'openDirectory')
            throw new Error('Expected a folder chooser')
          return { canceled: false, filePaths: [repo] }
        },
      })
      shell.showItemInFolder = (path) => {
        if (path !== folder) throw new Error('Wrong Finder target')
        process.env.TANGENT_TEST_REVEALED = path
      }
    },
    { folder, repo },
  )
  await settings(page, 'Untitled')
  await board(page, 'Board folder').click()
  await expect(board(page, repo)).toBeVisible()
  expect(tangent.read().workdir).toBe(repo)
  await page.screenshot({ path: info.outputPath('settings.png') })
  await board(page, 'Show in Finder').click()
  await expect.poll(() => app.evaluate(() => process.env.TANGENT_TEST_REVEALED)).toBe(folder)
  await addBlock(page, 'Keep the setting')
  await page.keyboard.press('Escape')
  await expect.poll(() => tangent.read().blocks).toHaveLength(1)
  expect(tangent.read().workdir).toBe(repo)
  await settings(page, 'Untitled')
  await board(page, 'Use board folder').click()
  await expect(board(page, 'Board folder')).toBeVisible()
  expect(tangent.read().workdir).toBeNull()
})

test('Trash asks once per attempt, respects Cancel and replaces the last board', async ({
  tangent,
}) => {
  const { page, app } = await tangent.launch()
  await expect(board(page, 'Untitled')).toBeVisible()
  const original = tangent.read()
  const trash = join(dirname(tangent.boards), 'Trash')
  // Never open a sheet or use the owner's real Trash. Substitute only OS endpoints
  // and fail the test if main asks twice, trashes on cancel, or passes another path.
  await app.evaluate(
    ({ dialog, shell }, { trash, folder }) => {
      let prompts = 0
      Object.assign(dialog, {
        showMessageBox: async () => {
          process.env.TANGENT_TEST_PROMPTS = String(++prompts)
          return { response: prompts === 1 ? 0 : 1 }
        },
      })
      shell.trashItem = async (path) => {
        if (prompts !== 2 || path !== folder) throw new Error('Unexpected Trash request')
        process.getBuiltinModule('fs').renameSync(path, trash)
      }
    },
    { trash, folder: join(tangent.boards, original.id) },
  )
  await settings(page, 'Untitled')
  await board(page, 'Move to Trash…').click()
  await expect.poll(() => app.evaluate(() => process.env.TANGENT_TEST_PROMPTS)).toBe('1')
  expect(tangent.read()).toEqual(original)
  expect(existsSync(trash)).toBe(false)
  await addBlock(page, 'Preserve in Trash')
  await settings(page, 'Untitled')
  await board(page, 'Move to Trash…').click()
  await expect.poll(() => existsSync(join(trash, 'board.json'))).toBe(true)
  await expect(page.locator('.block')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  expect(tangent.read().id).not.toBe(original.id)
  expect(parse(readFileSync(join(trash, 'board.json'), 'utf8')).blocks[0]?.text).toBe(
    'Preserve in Trash',
  )
  expect(await app.evaluate(() => process.env.TANGENT_TEST_PROMPTS)).toBe('2')
})

test('a corrupt board stays listed with its message beside a working canvas', async ({
  tangent,
}) => {
  const folder = join(tangent.boards, 'damaged')
  mkdirSync(folder, { recursive: true })
  const file = join(folder, 'board.json')
  writeFileSync(file, '{')
  const before = statSync(file)
  const { page } = await tangent.launch()
  await expect(page.getByRole('alert')).toContainText('damaged')
  await page.getByRole('button', { name: 'New board' }).click()
  await nameBoard(page, 'Healthy board')
  await tangent.quit()
  const { page: reopened } = await tangent.launch()
  await expect(reopened.getByRole('alert')).toContainText('not valid JSON')
  await expect(reopened.locator('h1')).toHaveText('Healthy board')
  await expect(board(reopened, 'damaged')).toHaveCount(0)
  await tangent.quit()
  expect(readFileSync(file, 'utf8')).toBe('{')
  expect(statSync(file).mtimeMs).toBe(before.mtimeMs)
})

test('a failed switch leaves the old board editable and does not change the last-open choice', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await expect(board(page, 'Untitled')).toBeVisible()
  const file = join(tangent.boards, tangent.read().id, 'board.json')
  await page.keyboard.press('Meta+n')
  await nameBoard(page, 'Active')
  // The folder was readable when listed. It becomes invalid before the click.
  writeFileSync(file, '{')
  await board(page, 'Untitled').click()
  await expect(page.locator('.board-list').getByRole('alert')).toContainText('not valid JSON')
  await expect(page.locator('h1')).toHaveText('Active')
  await addBlock(page, 'Still here')
  await tangent.quit()
  expect(readFileSync(file, 'utf8')).toBe('{')
  const { page: reopened } = await tangent.launch()
  await expect(reopened.locator('h1')).toHaveText('Active')
  await expect(reopened.locator('.block')).toHaveText('Still here')
})
