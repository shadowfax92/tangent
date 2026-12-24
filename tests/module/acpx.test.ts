/** Drive the pinned runtime over stdio. Only executables inside each temporary
 * PATH can run, and the synthetic peer records protocol actions, never prompts. */
import { syntheticHome as homedir } from '../isolated-home'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { apply, emptyBoard, type Board } from '../../src/board-document'
import { Runner } from '../../src/runner'
import { note } from '../fixtures'
import { acpx } from '../../src/runner/acpx'
import { resolveProfile } from '../../src/runner/transport'

const roots: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tangent agent '))
  roots.push(root)
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const peer = resolve('tests/peer.mjs')
  function stub(name: string, body = `exec "${process.execPath}" "${peer}" "$@"`) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 })
  }
  for (const name of ['node', 'claude', 'codex', 'agy']) stub(name)
  const client = () => acpx(root, bin)
  const launch = {
    cwd: root,
    profile: '',
    agent: 'claude' as const,
    choice: { login: { kind: 'native' as const } },
  }
  const calls = () =>
    existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8') : ''
  function mode(value: string) {
    writeFileSync(join(root, 'mode'), value)
  }
  return { root, bin, stub, client, launch, calls, mode }
}
test('Native resolves installed tools without Ark and rejects ambient grants', async () => {
  const { bin, client, launch, calls } = fixture()
  rmSync(join(bin, 'codex'))
  const transport = client()
  expect(transport.availability().codex).toMatch(/Install/)
  expect(transport.availability().claude).toBeUndefined()
  await expect(transport.profiles()).rejects.toThrow(/Ark not installed/)
  expect(await resolveProfile(transport, launch)).toBe('')
  vi.stubEnv('ACPX_AUTH_FAKE', 'private-marker')
  await expect(transport.open(launch)).rejects.toThrow(/clean/)
  expect(calls()).toBe('')
})

test('a grouped catalog is read without setting or prompting, pins require confirmation, and only root usage counts', async () => {
  const { client, bin, launch, calls, mode } = fixture()
  for (const key of ['XDG_CONFIG_HOME', 'ANTHROPIC_API_KEY', 'CODEX_HOME', 'ARK_KEYCHAIN_DIR'])
    vi.stubEnv(key, 'private-marker')
  const transport = client()
  const preview = await transport.inspect(launch, new AbortController().signal)
  expect(preview).toMatchObject({
    current: 'first',
    support: 'selectable',
    options: [{ id: 'first' }, { id: 'default' }, { name: 'Fable', id: 'fixture-fable' }],
  })
  expect(JSON.stringify(preview)).not.toContain('private-marker')
  expect(calls()).not.toMatch(/set_config|prompt|private-marker|poison":true/)
  expect(calls()).toContain(join(bin, 'claude'))
  expect(JSON.parse(calls().split('\n')[0] ?? '').home).toBe(homedir)
  mode('reports')
  const models: unknown[] = []
  const session = await transport.open(
    { ...launch, choice: { ...launch.choice, modelId: 'fixture-fable' } },
    undefined,
    (m) => models.push(m),
  )
  try {
    for await (const chunk of session.prompt('test')) expect(chunk).toEqual({ text: 'Hello' })
    expect(models.at(-1)).toMatchObject({
      session: { source: 'setter', id: 'fixture-fable' },
      reported: { source: 'claude-usage', id: 'resolved' },
      multipleReports: true,
    })
    expect(calls()).toMatch(/session\/set_config_option.*fixture-fable.*\n.*session\/prompt/)
  } finally {
    await session.close()
  }
})

test.each([
  'legacy',
  'empty',
  'ambiguous',
  'echo',
  'mismatch',
  'refuse',
  'race',
  'revoked',
  'reverted',
  'signed-out',
  'out',
  'slow-set',
  'hang',
  'disconnect',
])('%s cannot dispatch an unverified pin or replay', async (scenario) => {
  const { root, bin, mode, launch, calls } = fixture()
  mode(scenario)
  const transport = acpx(root, bin, 700)
  const outcome = async () => {
    const session = await transport.open({
      ...launch,
      choice: { ...launch.choice, modelId: 'fixture-fable' },
    })
    try {
      for await (const chunk of session.prompt('do not send')) void chunk
    } finally {
      await session.close()
    }
  }
  await expect(outcome()).rejects.toThrow(/Model|Login|timed out|Agent/)
  expect(calls()).not.toContain('session/prompt')
  expect(
    calls()
      .split('\n')
      .filter((line) => line.includes('argv')),
  ).toHaveLength(1)
})
test('a matching private proof permits an exact child after relaunch, changed accounts and copies use fresh context', async () => {
  const { client, launch, root, calls, mode } = fixture()
  const scope = { directory: root, boardId: 'board', runId: 'parent' }
  const session = await client().open({ ...launch, scope })
  for await (const chunk of session.prompt('parent')) void chunk
  expect(existsSync(join(root, 'save-checks'))).toBe(false)
  session.commit?.()
  await session.close()
  const request = {
    ...launch,
    scope: { ...scope, runId: 'reply' },
    forkFrom: session.id,
    parent: { runId: 'parent', model: 'first' },
  }
  const child = await client().open(request)
  expect(child.id).toMatch(/^child-/)
  await child.close()
  expect(calls()).toContain('session/load')
  for (const scenario of ['anonymous', 'drift', 'workspace', 'uncertain']) {
    mode(scenario)
    const unverified = await client().open(request)
    expect(unverified.freshReason).toBe(scenario === 'drift' ? 'model changed' : 'identity unknown')
    await unverified.close()
  }
  mode('other')
  const changed = await client().open(request)
  expect(changed.freshReason).toBe('identity unknown')
  await changed.close()
  mode('')
  const copied = await client().open({ ...request, scope: { ...scope, directory: 'new' } })
  expect(copied.freshReason).toBe('identity unknown')
  await copied.close()
  expect(calls().match(/session\/fork/g)).toHaveLength(1)
  expect(calls()).not.toContain('session/set_config')
  mode('wrong-child')
  await expect(client().open(request)).rejects.toThrow(/wrong session/)
  mode('no-fork')
  const unsupported = await client().open(request)
  expect(unsupported.freshReason).toBe('fork unavailable')
  await unsupported.close()
}, 20000)

test('Ark inventory is projected, isolation is validated, and private argv is used only by agy', async () => {
  const { stub, root, bin, client, launch, calls } = fixture()
  const { relative } = await import('node:path')
  const home = join(root, 'ark')
  const row = {
    tool: 'codex',
    profile: 'one',
    exists: true,
    enabled: true,
    health: 'ok',
    secret: 'private-marker',
  }
  const list = JSON.stringify({
    schema_version: 1,
    profiles: [{ ...row, enabled: false, profile: 'disabled' }, row],
  })
  const plan = {
    schema_version: 1,
    provider: 'ark',
    tool: 'codex',
    profile: 'one',
    home,
    env: { CODEX_HOME: home },
    unset_env: ['ANTHROPIC_API_KEY'],
    command: ['codex', 'ignore'],
    leading_args: [],
    merged_args: [],
    executable: '',
  }
  function setup(value: unknown) {
    stub(
      'ark',
      `if [ "$*" = "ls --json --all --no-persist" ]; then echo '${list}'; exit 0; fi
 case "$*" in
 "prepare codex -p one --skip-sync --json"|"prepare agy -p one --skip-sync --json -- acp") echo '${JSON.stringify(value)}';;
 *) exit 1;;
 esac`,
    )
  }
  setup(plan)
  const transport = client()
  expect(await transport.profiles()).toEqual([
    { agent: 'codex', name: 'disabled', health: 'disabled' },
    { agent: 'codex', name: 'one', health: 'ok' },
  ])
  const request = {
    ...launch,
    profile: 'one',
    agent: 'codex' as const,
    choice: { login: { kind: 'ark-named' as const, name: 'one' } },
  }
  const controller = new AbortController()
  await transport.inspect(request, controller.signal)
  expect(calls()).toContain(home)
  expect(calls()).not.toMatch(/ignore|CODEX_PATH|private-marker/)
  setup({ ...plan, env: { CODEX_HOME: 'wrong' } })
  await expect(transport.open(request)).rejects.toThrow(/isolation/)
  const flag = `--app_data_dir=${relative(join(homedir, '.gemini'), home)}`
  const agy = {
    ...plan,
    tool: 'agy',
    executable: join(bin, 'agy'),
    command: ['agy', 'tail'],
    leading_args: [flag],
    merged_args: ['acp'],
    env: { HOME: homedir, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true' },
    unset_env: ['AGY_ADC_AUTH', 'GEMINI_API_KEY', 'AGY_LLM_GATEWAY_URL'],
  }
  setup(agy)
  await (await transport.open({ ...request, agent: 'agy' })).close()
  expect(calls()).toContain(JSON.stringify([flag, 'tail', 'acp']))
  setup({ ...agy, merged_args: ['acp', flag] })
  await expect(transport.open({ ...request, agent: 'agy' })).rejects.toThrow(/isolation/)
})

test('a literal default pin is sent, but legacy-only and absent controls still allow unpinned runs', async () => {
  const { launch, mode, calls, bin, client } = fixture()
  const transport = client()
  for (const scenario of ['legacy', 'empty', 'effort']) {
    mode(scenario)
    const preview = await transport.inspect(launch, new AbortController().signal)
    expect(preview.support).toBe(scenario === 'legacy' ? 'read-only' : 'unknown')
    const session = await transport.open({ ...launch, agent: 'agy' })
    for await (const chunk of session.prompt('ok')) void chunk
    await session.close()
  }
  expect(calls()).not.toContain('set_config')
  expect(calls()).toContain('"argv":["acp"]')
  mode('')
  const reports: unknown[] = []
  const session = await transport.open(
    { ...launch, agent: 'codex', choice: { ...launch.choice, modelId: 'default' } },
    undefined,
    (e) => reports.push(e),
  )
  for await (const chunk of session.prompt('ok')) void chunk
  await session.close()
  expect(calls()).toContain(join(bin, 'codex'))
  expect(calls()).toMatch(/session\/set_config_option.*"default"/)
  expect(reports).toEqual([{ session: { id: 'default', source: 'setter' } }])
}, 15000)
test('a changed selection stays marked even if it returns to its original value', async () => {
  const { launch, client, mode } = fixture()
  mode('changes')
  const reports: unknown[] = []
  const session = await client().open(launch, undefined, (e) => reports.push(e))
  for await (const chunk of session.prompt('ok')) void chunk
  await session.close()
  expect(reports.at(-1)).toMatchObject({
    session: { id: 'first' },
    selectionChanged: true,
    finalSelection: 'first',
    reported: { id: 'first' },
  })
})
test.each(['hang', 'slow-set'])(
  'cancel during %s closes the owned peer and never prompts',
  async (scenario) => {
    const { launch, client, mode, calls } = fixture()
    mode(scenario)
    const controller = new AbortController()
    const request = client().open(
      { ...launch, choice: { ...launch.choice, modelId: 'first' } },
      controller.signal,
    )
    await vi.waitFor(
      () =>
        expect(calls()).toContain(
          scenario === 'hang' ? 'session/new' : 'session/set_config_option',
        ),
      { timeout: 3000 },
    )
    controller.abort()
    await expect(request).rejects.toThrow()
    expect(calls()).not.toContain('session/prompt')
    const { pid } = JSON.parse(calls().split('\n')[0] ?? '')
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 3000 })
  },
  10000,
)

test('malformed provider stdout cannot reach the host log', async () => {
  const { client, mode, launch } = fixture()
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    mode('noise')
    await client().inspect(launch, new AbortController().signal)
    expect(errors.mock.calls.some((call) => String(call).includes('private-marker'))).toBe(false)
  } finally {
    errors.mockRestore()
  }
})

// Use real parent and reply receipts so the fork is authorized by the same
// private proof as a normal continuation, even across separate runtimes.
test.each(['fork-missing', 'fork-other', 'fork-ambiguous', 'fork-auth', 'fork-wait'])(
  'Codex recovery only sends full context for the missing parent (%s)',
  async (scenario) => {
    const { root, client, mode, calls } = fixture()
    async function run(input: Board, blockId: string, runId: string) {
      const board = apply(input, {
        type: 'startRun',
        agent: 'codex',
        id: runId,
        blockId,
        slot: 0,
        choice: { login: { kind: 'native' }, modelId: 'first' },
        directory: root,
        startedAt: note.createdAt,
      }).board
      const runner = new Runner(client(), 'Board skill', () => {})
      const running = runner.start({ directory: root, board, runId })
      if (runId === 'reply' && scenario === 'fork-wait') {
        try {
          await vi.waitFor(() => expect(calls()).toContain('session/fork'), { timeout: 4000 })
        } finally {
          runner.cancel(runId)
        }
      }
      await running
      const result = runner.recover(root, board).find((event) => event.runId === runId)
      if (!result || result.type === 'status') throw new Error('Missing terminal receipt')
      return apply(board, { type: 'finishRun', result, position: { x: 0, y: 0 } }).board
    }
    const initial = apply(emptyBoard('board'), {
      type: 'setInstructions',
      text: 'Keep it brief.',
    }).board
    const parent = await run(
      apply(initial, { type: 'insert', block: note }).board,
      note.id,
      'parent',
    )
    expect(parent.runs[0]?.status).toBe('done')
    const next = apply(parent, {
      type: 'batch',
      commands: [
        { type: 'insert', block: { ...note, id: 'follow', text: 'Why?' } },
        { type: 'connect', arrow: { id: 'arrow', from: 'answer-parent', to: 'follow' } },
      ],
    }).board
    const before = calls().length
    mode(scenario)
    writeFileSync(
      join(root, 'expected'),
      [
        'Board skill',
        JSON.stringify({ id: 1, type: 'user', message: note.text }),
        JSON.stringify({ id: 2, type: 'ai', message: 'Hello' }),
        JSON.stringify({ id: 3, type: 'user', message: 'Why?' }),
        'Board instructions for this turn (JSON string) "Keep it brief."',
        `Reply to message 3. Your output folder is "${root}/runs/reply/out".`,
      ].join('\n'),
    )
    const reply = (await run(next, 'follow', 'reply')).runs[1]
    const wire = calls().slice(before)
    expect(wire.match(/session\/fork/g)).toHaveLength(1)
    expect(wire.match(/session\/new/g)).toHaveLength(1)
    expect(wire).not.toContain('session/load')
    if (scenario !== 'fork-missing') {
      expect(reply?.status).toBe(scenario === 'fork-wait' ? 'cancelled' : 'failed')
      expect(wire).not.toContain('session/prompt')
      return
    }
    expect(reply).toMatchObject({
      status: 'done',
      start: 'fresh',
      startReason: 'save missing',
      models: { session: { source: 'setter', id: 'first' } },
    })
    expect(reply?.parentRunId).toBeUndefined()
    expect(reply?.sessionId).not.toBe(parent.runs[0]?.sessionId)
    expect(wire.match(/session\/prompt/g)).toHaveLength(1)
    expect(wire).toContain(JSON.stringify(['session/prompt', reply?.sessionId, null]))
    expect(wire).toContain('"fullContext":true')
  },
  15000,
)
