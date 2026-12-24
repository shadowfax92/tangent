/** Opt-in acceptance probes at the Electron entry point. One hidden app per
 * probe keeps Stop's process check independent of every other active session. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron, expect, type Page } from '@playwright/test'
import { type Agent, chooseProfile } from '../src/agents'
import { type Board, parse } from '../src/board-document'
import { loadSettings, saveSettings } from '../src/runner/settings'
import { skipReason } from './smoke-profiles'

type Probe = { page: Page; pid: number; read: () => Board }

// Ask for children of this app only. Never match a user's adapter by name
// across the machine. Keep PIDs across reparenting if a parent exits first.
function children(pid: number) {
  const result = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' })
  if (result.status === 1) return []
  assert.equal(result.status, 0)
  return result.stdout.trim().split(/\s+/).map(Number)
}

function processes(ids: number[]) {
  if (!ids.length) return []
  const result = spawnSync('ps', ['-p', ids.join(','), '-o', 'pid=,comm='], { encoding: 'utf8' })
  if (result.status === 1 && !result.stderr) return []
  assert.equal(result.status, 0)
  return result.stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [pid, ...command] = line.trim().split(/\s+/)
      return { pid: Number(pid), command: command.join(' ').split('/').at(-1) }
    })
}

export async function checkStop({ page, pid, read }: Probe) {
  const card = page.locator('.run-card')
  const answers = page.locator('.block[data-author="ai"]')
  await page.mouse.dblclick(420, 120)
  await page
    .getByRole('textbox', { name: 'Block text' })
    .fill(
      'Count slowly from 1 to 200, one number per line. Reply in text only. Do not use tools or files.',
    )
  await page.keyboard.press('Meta+Enter')
  // Wait until the session has actually opened. A Stop while checking Ark
  // would exercise the placeholder without cancelling an ACP turn.
  await expect(card.locator('.activity')).toHaveText(/Thinking|Writing/, { timeout: 45000 })
  const started = Date.now()
  await delay(350)
  const adapters = processes(children(pid)).filter(({ command }) =>
    /^(node|agy)$/i.test(command ?? ''),
  )
  const owned = adapters.map(({ pid }) => pid)
  for (const child of owned) owned.push(...children(child))
  await card.locator('.stop').click()
  console.log(
    'Stop after session opened',
    Date.now() - started,
    'ms, app',
    pid,
    'adapter tree',
    owned,
  )
  assert(owned.length > 0)
  await expect(card).toHaveCount(0)
  await expect.poll(() => processes(owned).length, { timeout: 10000 }).toBe(0)
  await expect.poll(() => read().runs[0]?.status).toBe('cancelled')
  await expect(answers).toHaveCount(0)
  console.log('Cancelled, card gone, no answer, ps found no surviving PID. Retrying once.')
  await page.locator('.block[data-author="user"]').click()
  await page.keyboard.press('Meta+Enter')
  await expect(answers).toHaveCount(1, { timeout: 120000 })
  await expect.poll(() => read().runs[1]?.status).toBe('done')
  const { runs, blocks } = read()
  const [cancelled, retry] = runs
  assert(cancelled && retry && runs.length === 2 && blocks.length === 2)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.outputs.length, 0)
  assert.equal(retry.blockId, cancelled.blockId)
  assert.equal(retry.agent, cancelled.agent)
  assert.equal(retry.profile, cancelled.profile)
  assert.equal(blocks[1]?.runId, retry.id)
  console.log('PASS retry on same block, one answer, stopped run still has no outputs')
}

export async function probeApp(
  profiles: Partial<Record<Agent, string>>,
  selected: Agent[],
  check: (probe: Probe) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), 'tangent-live-'))
  const profile = join(root, 'profile')
  const boards = join(root, 'boards')
  const executablePath = process.env.TANGENT_EXECUTABLE
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  let read: (() => Board) | undefined
  try {
    mkdirSync(profile)
    const prefs = loadSettings(profile)
    for (const agent of selected) {
      const name = profiles[agent]
      if (!name) throw new Error('Missing approved Ark profile')
      prefs.choices[agent] = { login: { kind: 'ark-named', name } }
    }
    saveSettings(profile, { ...prefs, lastUsed: selected })
    app = await _electron.launch({
      executablePath,
      args: executablePath ? [] : ['.'],
      env: {
        ...process.env,
        TANGENT_HOME: boards,
        TANGENT_USER_DATA: profile,
        TANGENT_HIDDEN: '1',
      },
    })
    const page = await app.firstWindow()
    page.setDefaultTimeout(5000)
    const pid = app.process().pid
    assert(
      pid &&
        (await app.evaluate(
          ({ app, BrowserWindow }, folder) =>
            app.getPath('userData') === folder &&
            BrowserWindow.getAllWindows().every((win) => !win.isVisible() && !win.isFocused()),
          profile,
        )),
    )
    await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
    const settings = await page.evaluate(() => window.tangent.agentSettings())
    assert.deepEqual(settings.settings, { ...prefs, lastUsed: selected })
    const inventory = await page.evaluate(() => window.tangent.profiles())
    for (const agent of selected) {
      const name = profiles[agent]
      assert(name)
      console.log(agent, name)
      try {
        chooseProfile(inventory, agent, name)
      } catch {
        console.log(
          'SKIPPED',
          agent,
          name,
          inventory.find((p) => p.agent === agent && p.name === name)?.health ?? 'missing',
        )
        return
      }
    }
    const [board] = (await page.evaluate(() => window.tangent.list())).entries
    assert(board)
    const path = join(boards, board.folder, 'board.json')
    read = () => parse(readFileSync(path, 'utf8'))
    await check({ page, pid, read })
  } catch {
    // Suppress Playwright dumps and raw adapter errors, which may contain
    // private provider output. Print only synthetic run state.
    const runs = read?.().runs ?? []
    const skipped = runs.find((r) => r.status === 'failed' && skipReason(r.error ?? ''))
    if (skipped) {
      console.log('SKIPPED', skipped.agent, skipped.profile, skipReason(skipped.error ?? ''))
      return
    }
    console.error(
      'FAILED app smoke',
      selected,
      runs.map((r) => [r.agent, r.status, r.start, r.outputs.length]),
    )
    process.exitCode = 1
  } finally {
    try {
      await app?.close()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
}

// Two turns in parallel, then one reply on each branch and one fresh rerun
// after an edit. Poll the durable board so a predicted fork cannot pass.
export async function checkFlow({ page, read }: Probe) {
  const input = page.getByRole('textbox', { name: 'Block text' })
  const block = (id: string) => page.locator(`[data-id="${id}"] .block`)
  async function completed(index: number) {
    await expect
      .poll(
        () => {
          const status = read().runs[index]?.status
          return status && status !== 'running'
        },
        { timeout: 120000 },
      )
      .toBe(true)
    const run = read().runs[index]
    assert(run?.status === 'done')
    console.log(
      'Run',
      index + 1,
      run.agent,
      run.start,
      run.startReason ?? 'fork',
      run.outputs.length,
      'blocks',
    )
    return run
  }
  await page.mouse.dblclick(360, 82)
  await input.fill(
    'Compare a dot and a dash. Write only answer.json with two linked blocks (summary and child), five words each. No other files.',
  )
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.run-card')).toHaveCount(2)
  const parents = await Promise.all([completed(0), completed(1)])
  // Prefer a plain answer for the first reply if one provider chose plain text.
  parents.sort((a, b) => a.outputs.length - b.outputs.length)
  for (const [index, parent] of parents.entries()) {
    const part = index ? parent.outputs[1] : parent.outputs.at(-1)
    assert(part)
    await block(part.blockId).click()
    await page.keyboard.press('Tab')
    await input.fill('Reply only with PEAR. Do not use tools or files.')
    await page.keyboard.press('Escape')
    for (const agent of parents.map((p) => p.agent)) {
      const toggle = page.locator(`.run-bar button[data-agent="${agent}"]`)
      if (((await toggle.getAttribute('aria-pressed')) === 'true') !== (agent === parent.agent))
        await toggle.click()
    }
    await expect(page.locator('.run-origin')).toContainText('continues')
    await page.locator('.run-bar .run').click()
    const child = await completed(2 + index)
    assert.equal(child.start, 'continued')
    assert.equal(child.parentRunId, parent.id)
    assert.equal(child.inputs.at(-2)?.blockId, part.blockId)
    assert.notEqual(child.sessionId, parent.sessionId)
  }
  const [root, , , last] = read().runs
  const output = last?.outputs[0]
  assert(root && last && output)
  await block(root.blockId).dblclick()
  await input.fill('Compare two punctuation marks.')
  await page.keyboard.press('Escape')
  await expect(page.locator('.changed-above')).toHaveCount(
    read().blocks.filter((b) => b.author === 'ai').length,
  )
  // Group cards have no prompt of their own. Run the member while expanded,
  // then close the group before the asynchronous result is delivered.
  await block(last.blockId).click()
  await block(output.blockId).click({ modifiers: ['Shift'] })
  await page.keyboard.press('Meta+g')
  await page.getByRole('button', { name: 'Expand group' }).click()
  await block(last.blockId).click()
  await expect(page.locator('.run-origin')).toContainText('edited above')
  await page.locator('.run-bar .run').click()
  await page.getByRole('button', { name: 'Collapse', exact: true }).click()
  await expect(page.locator('.group-status')).toContainText('1 running')
  const rerun = await completed(4)
  assert.equal(rerun.start, 'fresh')
  assert.equal(rerun.startReason, 'edited above')
  const group = read().groups[0]
  assert(group?.collapsed && rerun.outputs.length)
  for (const part of rerun.outputs) assert(group.blockIds.includes(part.blockId))
  assert.equal(read().runs.length, 5)
  console.log('PASS continued both branches, changed above, fresh rerun joined collapsed group')
}
