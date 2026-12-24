/** Compare the path on the live canvas, in the panel, and at the native clipboard boundary. */
import { expect, type Page } from '@playwright/test'
import { BoardStore } from '../../src/board-store'
import { example, note } from '../fixtures'
import { drag, test } from './app'

async function write(page: Page, text: string) {
  await expect(page.getByRole('textbox', { name: 'Block text' })).toBeFocused()
  await page.keyboard.type(text)
  await page.keyboard.press('Escape')
}

test('a fork lights just its branch, a merge lights both, and panel navigation changes selection', async ({
  tangent,
}, info) => {
  const { page } = await tangent.launch()
  const canvas = page.getByRole('region', { name: 'Canvas' })
  const toggle = page.getByRole('button', { name: 'Path panel' })
  const panel = page.getByRole('complementary', { name: 'What the agent gets' })
  const messages = panel.locator('.path-text')
  const lit = canvas.locator('.on-path .block')
  const edges = canvas.locator('.react-flow__edge.on-path .react-flow__edge-path')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await page.mouse.dblclick(500, 130)
  await write(page, 'Topic')
  await page.keyboard.press('Tab')
  await write(page, 'Left')
  await canvas.getByText('Topic').click()
  await page.keyboard.press('Tab')
  await write(page, 'Right')
  await canvas.getByText('Left').click()
  await page.keyboard.press('Tab')
  await write(page, 'Merge')
  await page.keyboard.press('a')
  await drag(page, 900, 240, -300, 100)
  await expect(canvas.locator('.react-flow__edge')).toHaveCount(4)
  await page.keyboard.press('v')
  await canvas.getByText('Left').click()
  await expect(panel).toHaveCount(0)
  await expect(lit).toHaveText(['Topic', 'Left'])
  await expect(lit.first()).toHaveCSS('border-color', 'rgb(255, 176, 0)')
  await expect(edges).toHaveCount(1)
  await expect(edges).toHaveCSS('stroke', 'rgb(255, 176, 0)')
  await expect(edges).toHaveAttribute('marker-end', /active-head/)
  const sibling = canvas.locator('.react-flow__node').filter({ hasText: 'Right' })
  await expect(sibling).toHaveCSS('opacity', '1')
  await page.keyboard.press('p')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(panel).toHaveCSS('width', '288px')
  await expect(panel).toContainText('2 blocks · 2 words')
  await expect(messages).toHaveText(['Topic', 'Left'])
  await expect(sibling).toHaveCSS('opacity', '0.88')
  await expect(canvas.locator('.react-flow__edge:not(.on-path)').first()).toHaveCSS(
    'opacity',
    '0.88',
  )
  await page.screenshot({ path: info.outputPath('fork.png') })

  await canvas.getByText('Merge').click()
  await expect(lit).toHaveText(['Topic', 'Left', 'Right', 'Merge'])
  await expect(edges).toHaveCount(4)
  await expect(messages).toHaveText(['Topic', 'Left', 'Right', 'Merge'])
  await expect(panel.locator('[aria-current]')).toContainText('Merge')
  await page.screenshot({ path: info.outputPath('merge.png') })
  await messages.nth(2).click()
  await expect(canvas.locator('.block[data-selected="true"]')).toHaveText('Right')
  await expect(lit).toHaveText(['Topic', 'Right'])
  await expect(messages).toHaveText(['Topic', 'Right'])
  await toggle.click()
  await expect(panel).toHaveCount(0)
  await expect(canvas.locator('.react-flow__node:not(.on-path)').first()).toHaveCSS('opacity', '1')
  await expect(lit).toHaveText(['Topic', 'Right'])

  await toggle.click()
  await canvas.getByText('Left').click({ modifiers: ['Shift'] })
  await expect(panel).toContainText('2 blocks selected')
  await expect(messages).toHaveCount(0)
  await expect(lit).toHaveCount(0)
  await expect(edges).toHaveCount(0)
  await expect(sibling).toHaveCSS('opacity', '1')
  await page.keyboard.press('Escape')
  await expect(panel).toContainText('No block selected')
  await expect(panel.getByRole('button')).toHaveCount(0)
  await expect(lit).toHaveCount(0)
  await expect(edges).toHaveCount(0)
  await page.keyboard.press('p')
  await expect(panel).toHaveCount(0)
})

test('full AI text and file names appear even when clipped, and copy sends exact JSON lines', async ({
  tangent,
}, info) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const initial = store.load()
  const answer = example.blocks[1]
  if (!answer) throw new Error('Missing fixture answer')
  const text = `**Full** text\n${'Another line\n'.repeat(14)}Last "quote".`
  const files = [
    ...answer.files,
    { name: 'Notes.txt', path: 'assets/def.txt', mediaType: 'text/plain' },
  ]
  store.save({
    ...initial,
    blocks: [
      { ...note, x: 352, y: 32 },
      { ...answer, text, files, x: 56, y: 124 },
      { ...note, id: 'sibling', text: 'Unrelated', x: 546, y: 124 },
    ],
    arrows: [...example.arrows, { id: 'other', from: note.id, to: 'sibling' }],
    runs: example.runs,
  })
  store.flush()
  const { app, page } = await tangent.launch()
  // Exercise the real bridge in a hidden window, without replacing the owner's clipboard.
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = async (value) => {
      process.env.TANGENT_TEST_COPY = value
    }
  })
  await page.locator('.block[data-author="ai"]').click()
  await expect(page.getByRole('button', { name: 'more' })).toBeVisible()
  await page.keyboard.press('p')
  const panel = page.getByRole('complementary', { name: 'What the agent gets' })
  await panel.getByRole('textbox', { name: 'Board instructions' }).fill('Keep out of path JSON.')
  await expect(panel.locator('.agent')).toHaveText(['You', 'claude · Selected'])
  await expect(panel.locator('[data-agent="claude"]')).toBeVisible()
  const message = `${answer.title}\n${text}`
  expect(await panel.locator('.path-text').last().textContent()).toBe(message)
  await expect(panel.locator('.path-files')).toHaveText('table.md Notes.txt')
  await page.mouse.move(530, 700)
  await page.screenshot({ path: info.outputPath('full-preview.png') })
  await panel.getByRole('button', { name: 'Copy as JSON' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Path copied as JSON' })).toBeVisible()
  expect(await app.evaluate(() => process.env.TANGENT_TEST_COPY)).toBe(
    [
      JSON.stringify({ id: 1, type: 'user', message: note.text }),
      JSON.stringify({
        id: 2,
        type: 'ai',
        message,
        references: { attachments: ['assets/abc.md', 'assets/def.txt'] },
      }),
    ].join('\n'),
  )
})

test('editing, undo and deletion update the panel at the minimum window size', async ({
  tangent,
}, info) => {
  const { app, page } = await tangent.launch()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(840, 520))
  const toggle = page.getByRole('button', { name: 'Path panel' })
  await toggle.click()
  const panel = page.getByRole('complementary', { name: 'What the agent gets' })
  await expect(page.getByRole('region', { name: 'Canvas' })).toHaveCSS('width', '336px')
  await page.mouse.dblclick(250, 120)
  await write(page, 'Parent')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: 'Block text' })).toBeFocused()
  await page.keyboard.press('p')
  await expect(page.getByRole('textbox', { name: 'Block text' })).toHaveValue('p')
  const messages = panel.locator('.path-text')
  await expect(messages).toHaveText(['Parent', 'p'])
  const long = 'x'.repeat(800)
  await page.getByRole('textbox', { name: 'Block text' }).fill(long)
  await expect(messages.last()).toHaveText(long)
  const list = panel.getByRole('list')
  expect(
    await list.evaluate(
      (el) => el.scrollHeight > el.clientHeight && el.scrollWidth === el.clientWidth,
    ),
  ).toBe(true)
  await expect(panel.getByRole('button', { name: 'Copy as JSON' })).toBeInViewport()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+z')
  await expect(messages).toHaveText(['Parent', ''])
  await page.keyboard.press('Shift+Meta+z')
  await expect(messages.last()).toHaveText(long)
  await page.keyboard.press('Delete')
  await expect(panel).toContainText('No block selected')
  await expect(page.locator('.block')).toHaveText('Parent')
  await page.locator('.block').click()
  await expect(panel).toContainText('1 block · 1 word')
  await page.screenshot({ path: info.outputPath('compact.png') })
  await toggle.click()
  await expect(panel).toHaveCount(0)
})
