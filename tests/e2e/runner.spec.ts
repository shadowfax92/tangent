/** Hidden Electron run journeys, exercising real IPC and disk with the scripted transport. */
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { apply, parse } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'
import { note, tallPrompt } from '../fixtures'
import { themeMenu } from './theme'
import { drag, test } from './app'

async function write(page: Page, text = 'What is a tangent?', x = 460, y = 180) {
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await page.mouse.dblclick(x, y)
  const field = page.getByRole('textbox', { name: 'Block text' })
  await expect(field).toBeFocused()
  await field.fill(text)
}

const answer = '.block[data-author="ai"]'
const owner = '.block[data-author="user"]'

test('a run saves the measured height and follows the prompt during a drag', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await write(page, tallPrompt.text)
  // Launch straight from the editor, before a resize observer is guaranteed to run.
  await page.keyboard.press('Meta+Enter')
  const prompt = page.locator(owner)
  await expect(prompt).toHaveCSS('height', '226px')
  const card = page.locator('.run-card')
  await expect(card).toBeVisible()
  expect(tangent.read().runs[0]?.promptHeight).toBe(226)
  await drag(page, 500, 208, 72, 40)
  await expect.poll(() => prompt.boundingBox()).toMatchObject({ x: 532, y: 220 })
  expect(await card.boundingBox()).toMatchObject({ x: 532, y: 492 })
  await expect(page.locator(answer)).toBeVisible()
  expect(await page.locator(answer).boundingBox()).toMatchObject({ x: 532, y: 492 })
})

test('choose, run, keep editing, relaunch, read, and reply to the answer', async ({
  tangent,
}, info) => {
  const { page } = await tangent.launch()
  await write(page)
  await page.keyboard.press('Escape')
  await write(page, 'Separate branch', 830)
  await page.keyboard.press('Escape')
  await page.locator(owner).first().click()
  const bar = page.locator('.run-bar')
  const toggle = bar.locator('[data-agent="claude"][aria-pressed]')
  const run = bar.getByRole('button', { name: /^Run/ })
  const sibling = page.locator('.react-flow__node').last()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await toggle.hover()
  await expect(sibling).toHaveCSS('opacity', '0.88')
  await toggle.click()
  await expect(run).toBeDisabled()
  await toggle.focus()
  await page.mouse.move(300, 100)
  await expect(sibling).toHaveCSS('opacity', '0.88')
  await toggle.click()
  await page.screenshot({ path: info.outputPath('choose.png') })
  await run.click()
  const card = page.locator('.run-card')
  await expect(card).toContainText(/from canvas text · 1 block/i)
  await expect(card.locator('time')).toHaveText(/0:0\d/)
  await expect(card.locator('.activity')).toHaveText('Writing an answer…')
  const slot = await card.boundingBox()
  expect(slot).toMatchObject({ x: 460, y: 272, width: 264, height: 112 })
  await page.screenshot({ path: info.outputPath('working.png') })
  await page.locator(owner).last().dblclick()
  const editor = page.getByRole('textbox', { name: 'Block text' })
  await expect(editor).toBeFocused()
  await editor.fill('Still editing')
  await expect(page.locator(answer)).toContainText('This is a scripted Claude reply.')
  await expect(editor).toBeFocused()
  await page.keyboard.type(' here')
  await expect(editor).toHaveValue('Still editing here')
  await expect(card).toHaveCount(0)
  expect(await page.locator(answer).boundingBox()).toMatchObject({ x: slot?.x, y: slot?.y })
  await expect(page.locator('.react-flow__edge')).toHaveCount(1)
  await expect(page.getByLabel('Unread')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.mouse.click(330, 590)
  await page.screenshot({ path: info.outputPath('answer.png') })
  await tangent.quit()
  const board = tangent.read()
  const [record] = board.runs
  expect(record).toMatchObject({
    status: 'done',
    agent: 'claude',
    profile: '',
    choice: { login: { kind: 'native' } },
    slot: 0,
    start: 'fresh',
    cwd: join(tangent.boards, board.id),
    sessionId: expect.any(String),
    inputs: [{ blockId: board.blocks[0]?.id, rev: 1 }],
    outputs: [{ blockId: board.blocks[2]?.id, rev: 1 }],
  })
  expect(board.view).toEqual({ x: 0, y: 0, zoom: 1 })
  expect(board.blocks[2]).toMatchObject({ runId: record?.id, unread: true })
  expect(board.arrows).toMatchObject([{ from: record?.blockId, to: board.blocks[2]?.id }])
  const reopened = (await tangent.launch()).page
  await expect(reopened.locator(answer)).toHaveCount(1)
  await expect(reopened.getByLabel('Unread')).toBeVisible()
  await reopened.locator(answer).click()
  await expect(reopened.getByLabel('Unread')).toHaveCount(0)
  await expect(reopened.locator('.run-bar button')).toHaveCount(1)
  await reopened.keyboard.press('Meta+Enter')
  await reopened.getByRole('button', { name: /^Reply/ }).click()
  await expect(reopened.getByRole('textbox')).toBeFocused()
  await expect(reopened.locator('.react-flow__edge')).toHaveCount(2)
  await tangent.quit()
  expect(tangent.read().runs).toHaveLength(1)
  expect(tangent.read().blocks[2]?.unread).toBe(false)
})

test('Cmd+Return commits the edit, and an answer that lands off-board waits for reopen', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await write(page)
  await page.keyboard.press('Meta+Enter')
  await expect(page.getByRole('textbox')).toHaveCount(0)
  await expect(page.locator('.run-card')).toBeVisible()
  const first = tangent.read()
  const [run] = first.runs
  if (!run) throw new Error('Launch record was not flushed')
  expect(run.status).toBe('running')
  expect(first.blocks[0]?.text).toBe('What is a tangent?')
  await page.keyboard.press('Meta+n')
  const name = page.getByRole('textbox', { name: 'Board name' })
  await name.fill('Other')
  await name.press('Enter')
  const directory = join(tangent.boards, first.id)
  const result = join(directory, 'runs', run.id, 'result.json')
  await expect.poll(() => existsSync(result)).toBe(true)
  expect(JSON.parse(readFileSync(result, 'utf8'))).toMatchObject({ type: 'done', runId: run.id })
  expect(parse(readFileSync(join(directory, 'board.json'), 'utf8')).runs[0]?.status).toBe('running')
  await expect(page.locator('.block')).toHaveCount(0)
  await page.getByRole('button', { name: 'Untitled', exact: true }).click()
  await expect(page.locator(answer)).toHaveCount(1)
  await page.keyboard.press('Meta+z')
  await expect(page.locator(answer)).toHaveCount(0)
  await expect(page.locator('.react-flow__edge')).toHaveCount(0)
  await page.keyboard.press('Shift+Meta+z')
  await expect(page.locator(answer)).toHaveCount(1)
  await page.keyboard.press('Meta+z')
  await tangent.quit()
  const reopened = (await tangent.launch()).page
  await expect(reopened.locator(owner)).toHaveCount(1)
  await expect(reopened.locator(answer)).toHaveCount(0)
  await expect(reopened.locator('.run-card')).toHaveCount(0)
})

test('right click, stop and rerun beside an existing child', async ({ tangent }) => {
  const { page } = await tangent.launch()
  await write(page)
  await page.keyboard.press('Tab')
  await page.getByRole('textbox').fill('Existing')
  await page.keyboard.press('Escape')
  const prompt = page.locator(owner).first()
  await prompt.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Run Claude/ }).click()
  const card = page.locator('.run-card')
  await expect(card).toBeVisible()
  expect(await card.boundingBox()).toMatchObject({ x: 756, y: 272 })
  await page.getByRole('button', { name: 'Stop Claude' }).click()
  await expect(card).toHaveCount(0)
  await prompt.click()
  await page.keyboard.press('Meta+Enter')
  await expect(card).toBeVisible()
  await page.keyboard.press('Meta+.')
  await expect(card).toHaveCount(0)
  await prompt.click()
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator(answer)).toHaveCount(1)
  expect(await page.locator(answer).boundingBox()).toMatchObject({ x: 756, y: 272 })
  await tangent.quit()
  expect(tangent.read().runs.map((r) => r.status)).toEqual(['cancelled', 'cancelled', 'done'])
})

test('an interrupted run can be dismissed or retried without leaving a duplicate', async ({
  tangent,
}) => {
  const store = new BoardStore(tangent.boards, (error) => {
    throw error
  })
  const board = store.create()
  store.save(
    apply(
      { ...board, blocks: [{ ...note, x: 100, y: 100 }] },
      {
        type: 'batch',
        commands: [0, 1].map((slot) => ({
          type: 'startRun',
          agent: 'claude',
          choice: { login: { kind: 'native' } },
          id: `stale-${slot}`,
          blockId: note.id,
          slot,
          startedAt: note.createdAt,
        })),
      },
    ).board,
  )
  store.flush()
  const { page } = await tangent.launch()
  await expect(page.getByText('interrupted')).toHaveCount(2)
  await page.getByRole('button', { name: 'Dismiss' }).first().click()
  await page.getByRole('button', { name: 'Run again' }).click()
  await expect(page.locator('.run-card')).toHaveCount(1)
  await expect(page.locator(answer)).toHaveCount(1)
  await expect(page.locator('.run-card')).toHaveCount(0)
})

test('quit during a run leaves a recoverable interruption and no partial block', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await write(page)
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-card')).toBeVisible()
  await tangent.quit()
  const reopened = (await tangent.launch()).page
  await expect(reopened.locator('.run-card')).toContainText('interrupted')
  await expect(reopened.locator(answer)).toHaveCount(0)
  await reopened.getByRole('button', { name: 'Dismiss' }).click()
  await expect(reopened.locator('.run-card')).toHaveCount(0)
})

test('toggles reserve columns in pick order and remember the last launch across relaunch', async ({
  tangent,
}, info) => {
  const { page } = await tangent.launch()
  await write(page, 'What is life?', 345)
  await page.keyboard.press('Escape')
  const bar = page.locator('.run-bar')
  for (const agent of ['claude', 'agy', 'codex', 'claude']) {
    await bar.locator(`button[data-agent="${agent}"]`).click()
  }
  await page.screenshot({ path: info.outputPath('choose-three.png') })
  await bar.getByRole('button', { name: /^Run/ }).click()
  const cards = page.locator('.run-card')
  await expect(cards).toHaveCount(3)
  await expect(page.locator('.stop-all')).toContainText(/3 running/i)
  const order = ['agy', 'codex', 'claude']
  for (const [index, agent] of order.entries()) {
    const card = cards.nth(index)
    await expect(card.locator('.agent')).toHaveAttribute('data-agent', agent)
    expect(await card.boundingBox()).toMatchObject({ x: 345 + index * 296, y: 272 })
  }
  await page.screenshot({ path: info.outputPath('running-three.png') })
  await expect(page.locator(answer)).toHaveCount(3)
  await expect(page.locator('.stop-all')).toHaveCount(0)
  for (const [index, agent] of order.entries()) {
    const block = page.locator(answer).filter({ has: page.locator(`[data-agent="${agent}"]`) })
    expect(await block.boundingBox()).toMatchObject({ x: 345 + index * 296, y: 272 })
  }
  await page.screenshot({ path: info.outputPath('done-three.png') })
  await page.locator(owner).click()
  await bar.locator('[data-agent="codex"]').first().click()
  await tangent.quit()
  const next = (await tangent.launch()).page
  await next.locator(owner).click()
  await expect(next.locator('.run-bar [aria-pressed="true"]')).toHaveCount(3)
  await next.keyboard.press('Meta+Enter')
  // The rightmost answers can land outside the virtualized viewport.
  await expect(next.locator('.stop-all')).toContainText(/3 running/i)
  await expect(next.locator('.stop-all')).toHaveCount(0)
  await expect.poll(() => tangent.read().blocks.length).toBe(7)
  await tangent.quit()
  const board = tangent.read()
  expect(board.runs.map((run) => run.agent)).toEqual([...order, ...order])
  expect(board.runs.map((run) => run.slot)).toEqual([0, 1, 2, 3, 4, 5])
  expect(board.arrows).toHaveLength(6)
})

test('context menu, independent stop and global chip on a different board', async ({ tangent }) => {
  const { page } = await tangent.launch()
  await write(page)
  await page.keyboard.press('Escape')
  await page.locator(owner).click({ button: 'right' })
  await expect(page.getByRole('menuitem')).toHaveText([
    'Run Claude',
    'Run Codex',
    'Run agy',
    'Run all agents',
  ])
  await page.getByRole('menuitem', { name: 'Run all agents' }).click()
  await page.getByRole('button', { name: 'Stop Codex' }).click()
  await expect(page.locator('.run-card')).toHaveCount(2)
  const first = tangent.read()
  await page.keyboard.press('Meta+n')
  await page.getByRole('textbox', { name: 'Board name' }).press('Enter')
  await expect(page.locator('.stop-all')).toContainText(/2 running/i)
  await expect(page.locator('.board-row[data-running="true"]')).toHaveText(/Untitled/)
  await write(page, 'Second board')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.stop-all')).toContainText(/5 running/i)
  await page.getByRole('button', { name: /Stop all/ }).click()
  await expect(page.locator('.stop-all')).toHaveCount(0)
  await expect(page.locator('.run-card')).toHaveCount(0)
  await page.locator('.board-row:not([aria-current]) .board-name').click()
  await expect(page.locator(owner)).toContainText('What is a tangent?')
  await expect(page.locator('.run-card')).toHaveCount(0)
  await tangent.quit()
  const cancelled = parse(readFileSync(join(tangent.boards, first.id, 'board.json'), 'utf8'))
  expect(cancelled.runs.map((run) => run.status)).toEqual(['cancelled', 'cancelled', 'cancelled'])
  expect(cancelled.blocks).toHaveLength(1)
})

test('settings and profile errors survive relaunch and retry runs the failed agent', async ({
  tangent,
}, info) => {
  mkdirSync(tangent.profile)
  writeFileSync(
    join(tangent.profile, 'agents.json'),
    JSON.stringify({ lastUsed: ['codex'], profiles: { codex: 'limited' } }),
  )
  const { page, app } = await tangent.launch()
  await write(page)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+,')
  const sheet = page.getByRole('dialog', { name: 'Agent settings' })
  await expect(sheet.getByRole('combobox')).toHaveCount(6)
  await expect(sheet.getByLabel('Codex login').locator('option')).toHaveText([
    'Native',
    'Ark automatic · currently scripted',
    'Ark · scripted',
    'Ark · alternate',
    'Ark · limited · rate limited',
  ])
  await expect(sheet.getByLabel('Codex login')).toHaveValue('ark:limited')
  await sheet.getByLabel('agy login').selectOption('ark:alternate')
  await page.screenshot({ path: info.outputPath('settings.png') })
  await sheet.getByRole('button', { name: 'Save' }).click()
  await expect(sheet).toHaveCount(0)
  await page.locator(owner).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Run Codex/i }).click()
  await expect(page.locator('.run-error')).toHaveText('Codex profile limited is rate limited.')
  await page.locator(owner).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Run agy/i }).click()
  await expect(page.locator(answer)).toContainText('scripted agy reply')
  expect(
    await app.evaluate(
      ({ Menu }) =>
        Menu.getApplicationMenu()?.items[0]?.submenu?.items.find(
          (item) => item.label === 'Settings…',
        )?.accelerator,
    ),
  ).toEqual('CmdOrCtrl+,')
  await tangent.quit()
  expect(tangent.read().runs).toMatchObject([
    { agent: 'codex', profile: 'limited', status: 'failed' },
    { agent: 'agy', profile: 'alternate', status: 'done' },
  ])
  const reopened = (await tangent.launch()).page
  await expect(reopened.locator('.run-error')).toBeVisible()
  await reopened.keyboard.press('Meta+,')
  const next = reopened.getByRole('dialog', { name: 'Agent settings' })
  await expect(next.getByLabel('agy login')).toHaveValue('ark:alternate')
  await expect(next.getByLabel('Codex login')).toHaveValue('ark:limited')
  await next.getByLabel('Codex login').selectOption('ark:alternate')
  await next.getByRole('button', { name: 'Save' }).click()
  await reopened.getByRole('button', { name: 'Run again' }).click()
  await expect(reopened.locator(answer)).toHaveCount(2)
  await tangent.quit()
  expect(tangent.read().runs[2]).toMatchObject({
    agent: 'codex',
    profile: 'alternate',
    status: 'done',
  })
})

test('a second launch during a turn keeps each profile and prompt revision', async ({
  tangent,
}) => {
  const { page } = await tangent.launch()
  await write(page, 'First question')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-card')).toHaveCount(1)
  await page.keyboard.press('Meta+,')
  const sheet = page.getByRole('dialog', { name: 'Agent settings' })
  await sheet.getByLabel('Claude login').selectOption('ark:alternate')
  await sheet.getByRole('button', { name: 'Save' }).click()
  await page.locator(owner).dblclick()
  await page.getByRole('textbox', { name: 'Block text' }).fill('Later question')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.stop-all')).toContainText(/2 running/i)
  await expect(page.locator(answer)).toHaveCount(2)
  await tangent.quit()
  const board = tangent.read()
  expect(board.runs).toMatchObject([
    {
      agent: 'claude',
      profile: '',
      choice: { login: { kind: 'native' } },
      slot: 0,
      inputs: [{ rev: 1 }],
      status: 'done',
    },
    { agent: 'claude', profile: 'alternate', slot: 1, inputs: [{ rev: 2 }], status: 'done' },
  ])
})

test('native model selection without Ark separates a confirmed pin from the reported answer', async ({
  tangent,
}, info) => {
  const { page } = await tangent.launch('no-ark')
  await write(page)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+,')
  const sheet = page.getByRole('dialog', { name: 'Agent settings' })
  await expect(sheet).toContainText('Ark not installed')
  await expect(sheet).toContainText('Install agy')
  await expect(sheet.locator('footer [aria-live]')).toHaveCSS('color', 'rgb(255, 137, 148)')
  await expect(sheet.getByLabel('Claude login')).toHaveValue('native')
  const model = sheet.getByLabel('Claude model', { exact: true })
  await expect(model.locator('option')).toHaveCount(1)
  await sheet.getByRole('button', { name: 'Load models for Claude' }).click()
  await expect(sheet).toContainText('Preview session · fixture-one')
  await model.selectOption('fixture-fable')
  await expect(sheet).toContainText('Fable may use credits')
  await page.screenshot({ path: info.outputPath('native-model.png') })
  await sheet.getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.run-origin')).toContainText('Native · fixture-fable')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator(answer)).toContainText('Reported fixture-fable-version')
  await page.getByRole('button', { name: 'Claude run details' }).click()
  await expect(page.getByRole('dialog')).toContainText('Reported ID differs')
  await page.screenshot({ path: info.outputPath('reported.png') })
  await tangent.quit()
  const reopened = (await tangent.launch('no-ark')).page
  await expect(reopened.locator(answer)).toBeVisible()
  await reopened.keyboard.press('Meta+,')
  await expect(reopened.getByLabel('Claude model', { exact: true })).toHaveValue('fixture-fable')
  await expect(reopened.getByRole('dialog')).toContainText('Needs checking')
  expect(tangent.read().runs[0]).toMatchObject({
    choice: { login: { kind: 'native' }, modelId: 'fixture-fable' },
    models: {
      session: { id: 'fixture-fable', source: 'setter' },
      reported: { id: 'fixture-fable-version' },
    },
  })
})

test('changing login drops an in-flight catalog, preserves a missing pin and retries with today’s choice', async ({
  tangent,
}, info) => {
  const { page, app } = await tangent.launch()
  await write(page)
  await page.keyboard.press('Escape')
  await themeMenu(app, { select: 'Light' })
  await page.setViewportSize({ width: 840, height: 520 })
  await page.keyboard.press('Meta+,')
  const sheet = page.getByRole('dialog', { name: 'Agent settings' })
  const login = sheet.getByLabel('Claude login')
  const model = sheet.getByLabel('Claude model', { exact: true })
  const load = sheet.getByRole('button', { name: 'Load models for Claude' })
  await load.click()
  await login.selectOption('ark:alternate')
  await load.click()
  await expect(sheet).toContainText('Preview session')
  await expect(model.locator('option')).toHaveCount(3)
  await login.selectOption('ark-auto')
  await load.click()
  await expect(sheet).toContainText('Ark · scripted · Preview session')
  await model.selectOption('fixture-fable')
  await login.selectOption('ark:alternate')
  await expect(sheet).toContainText('Needs checking')
  await load.click()
  await expect(sheet).toContainText('Unavailable')
  await expect(model).toHaveValue('fixture-fable')
  await expect(sheet.getByRole('button', { name: 'Save' })).toBeInViewport()
  await page.screenshot({ path: info.outputPath('unavailable.png') })
  await sheet.getByRole('button', { name: 'Save' }).click()
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-error')).toContainText('Model unavailable')
  await expect(page.locator(answer)).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('failure.png') })
  await page.keyboard.press('Meta+,')
  await model.selectOption('')
  await sheet.getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.retry-choice')).toContainText('Provider default')
  await page.getByRole('button', { name: 'Run again' }).click()
  await expect(page.locator(answer)).toContainText('Reported fixture-one')
  await tangent.quit()
  expect(tangent.read().runs).toMatchObject([
    { status: 'cancelled', profile: 'alternate', choice: { modelId: 'fixture-fable' } },
    { status: 'done', profile: 'alternate', models: { session: { source: 'config' } } },
  ])
})

test('offline migration keeps a named Ark choice until a deliberate change and rejects extra probe fields', async ({
  tangent,
}) => {
  mkdirSync(tangent.profile)
  const file = join(tangent.profile, 'agents.json')
  const prior = JSON.stringify({ lastUsed: ['claude'], profiles: { claude: 'saved' } })
  writeFileSync(file, prior)
  const { page } = await tangent.launch('no-ark')
  await write(page)
  await page.keyboard.press('Escape')
  await expect(page.locator('.agent-notice')).toContainText('Codex, agy now use Native')
  await page.keyboard.press('Meta+,')
  const sheet = page.getByRole('dialog', { name: 'Agent settings' })
  await expect(sheet).toContainText('Ark not installed')
  const login = sheet.getByLabel('Claude login')
  await expect(login).toHaveValue('ark:saved')
  await expect(sheet.getByRole('button', { name: 'Load models for Claude' })).toBeDisabled()
  await login.selectOption('native')
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  expect(readFileSync(file, 'utf8')).toBe(prior)
  await expect(
    page.evaluate(() => {
      const request = {
        agent: 'claude' as const,
        folder: 'fake',
        requestId: crypto.randomUUID(),
        login: { kind: 'native' as const },
        cwd: 'private-marker',
      }
      return window.tangent.inspect(request)
    }),
  ).rejects.toThrow(/Invalid model request/)
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-error')).toContainText('Ark not installed')
  await expect(page.locator(answer)).toHaveCount(0)
  await expect(page.locator('.agent-notice')).toHaveCount(0)
  expect(JSON.parse(readFileSync(file, 'utf8')).choices.claude.login).toEqual({
    kind: 'ark-named',
    name: 'saved',
  })
})

test('corrupt choices leave the canvas editable and require explicit repair', async ({
  tangent,
}) => {
  mkdirSync(tangent.profile)
  const file = join(tangent.profile, 'agents.json')
  writeFileSync(file, '{broken')
  const { page } = await tangent.launch()
  await write(page)
  await page.keyboard.press('Escape')
  await expect(page.locator('.agent-notice')).toContainText('Invalid agent settings')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-card')).toHaveCount(0)
  expect(readFileSync(file, 'utf8')).toBe('{broken')
  await page.keyboard.press('Meta+,')
  await page.getByRole('button', { name: 'Back up and reset', exact: true }).click()
  await expect(page.locator('.agent-notice')).toHaveCount(0)
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator(answer)).toHaveCount(1)
})

test('a long saved model ID stays readable in details at minimum window size', async ({
  tangent,
}, info) => {
  mkdirSync(tangent.profile)
  const modelId = 'fixture-' + 'x'.repeat(490)
  const native = { login: { kind: 'native' } }
  writeFileSync(
    join(tangent.profile, 'agents.json'),
    JSON.stringify({
      version: 2,
      lastUsed: ['claude'],
      choices: { claude: { ...native, modelId }, codex: native, agy: native },
    }),
  )
  const { page } = await tangent.launch('no-ark')
  await page.setViewportSize({ width: 840, height: 520 })
  await write(page, 'Read the saved pin', 350, 103)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+,')
  const sheet = page.getByRole('dialog', { name: 'Agent settings' })
  await expect(sheet.getByLabel('Claude model', { exact: true })).toHaveValue(modelId)
  expect(
    await sheet.locator('.agent-rows').evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true)
  await sheet.getByRole('button', { name: 'Cancel' }).click()
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-error')).toContainText('Model unavailable')
  await page.getByRole('button', { name: 'Claude run details' }).click()
  const details = page.getByRole('dialog', { name: 'Run details' })
  await expect(details).toContainText(modelId)
  await expect(details).toBeInViewport({ ratio: 0.99 })
  expect(await details.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('long-model.png') })
  await page.keyboard.press('Escape')
  await expect(details).toBeHidden()
})
