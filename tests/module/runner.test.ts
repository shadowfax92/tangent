/** Exercise the main-process boundary with real board folders and scripted agent streams. */
import '../isolated-home'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { apply, type RunEvent, type RunResult, pathOf } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'
import { Runner } from '../../src/runner'
import { chooseProfile } from '../../src/agents'
import { listProfiles, loginPath } from '../../src/runner/ark'
import { buildPrompt } from '../../src/runner/prompt'
import { scripted } from '../../src/runner/scripted'
import { loadSettings } from '../../src/runner/settings'
import { groupBoard, transcript } from '../group-fixture'
import { example, note } from '../fixtures'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tangent-run-'))
  roots.push(root)
  const store = new BoardStore(join(root, 'boards'), (error) => {
    throw error
  })
  const initial = store.create()
  const runId = 'fresh'
  const { board } = apply(
    { ...initial, blocks: [note] },
    {
      type: 'startRun',
      agent: 'claude',
      choice: { login: { kind: 'native' } },
      id: runId,
      blockId: note.id,
      startedAt: new Date().toISOString(),
      slot: 2,
    },
  )
  store.save(board)
  const snapshot = store.snapshot(board.id)
  const file = join(snapshot.directory, 'runs', runId, 'result.json')
  return { store, root, file, request: { ...snapshot, runId } }
}

test('a fresh session gets the path, absolute board files and an existing output directory', async () => {
  const { store, root, request, file } = fixture()
  store.setWorkdir(request.board.id, root)
  const board = apply(
    {
      ...store.load(),
      blocks: [
        { ...note, files: [{ name: 'x', path: 'assets/x', mediaType: 'text/plain' }] },
        { ...note, id: 'sibling', text: 'DO NOT SEND' },
      ],
    },
    { type: 'move', id: note.id, x: 42, y: 20 },
  ).board
  const messages = pathOf(board, note.id).messages
  const output = join(request.directory, 'runs', request.runId, 'out')
  const events: RunEvent[] = []
  const transport = scripted([{ activity: 'Reading x' }, { text: '# Title\n' }, { text: 'Body' }])
  const open = transport.open
  transport.open = async (options, ...rest) => {
    expect(options).toMatchObject({ profile: '', agent: 'claude', cwd: root })
    expect(existsSync(output)).toBe(true)
    const session = await open(options, ...rest)
    return {
      ...session,
      prompt(text) {
        expect(text).toBe(
          buildPrompt({
            messages,
            directory: request.directory,
            output,
            preamble: 'first',
            newConversation: true,
            instructions: '',
          }),
        )
        expect(text).toContain(join(request.directory, 'assets/x'))
        expect(text).not.toContain('DO NOT SEND')
        return session.prompt(text)
      },
    }
  }
  const runner = new Runner(transport, 'first', (_, event) => {
    if (event.type === 'done') expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject(event)
    events.push(event)
  })
  await runner.start({ ...request, board })
  expect(events).toContainEqual(expect.objectContaining({ activity: 'Reading x' }))
  const result = events.at(-1)
  if (result?.type !== 'done') throw new Error(JSON.stringify(result))
  const command = { type: 'finishRun' as const, result, position: { x: 634, y: 96 } }
  const landed = apply(board, command)
  const answer = landed.board.blocks.at(-1)
  expect(answer).toMatchObject({
    author: 'ai',
    unread: true,
    title: 'Title',
    text: 'Body',
    runId: 'fresh',
    x: 634,
    y: 96,
  })
  expect(landed.board.arrows).toMatchObject([{ from: note.id, to: answer?.id }])
  expect(landed.board.runs).toMatchObject([
    {
      status: 'done',
      slot: 2,
      sessionId: result.sessionId,
      profile: '',
      choice: { login: { kind: 'native' } },
      cwd: root,
      inputs: [{ blockId: note.id, rev: note.rev }],
      outputs: [{ blockId: answer?.id, rev: 1 }],
    },
  ])
  expect(apply(landed.board, command).board).toBe(landed.board)
  const undone = apply(landed.board, landed.undo)
  expect(undone.board.blocks).toEqual(board.blocks)
  expect(undone.board.arrows).toEqual([])
  expect(runner.recover(request.directory, undone.board)).toEqual([])
  expect(apply(undone.board, undone.undo).board).toEqual(landed.board)
})

test('the preamble is sent exactly once, with JSON lines and a target footer in either mode', () => {
  const messages = pathOf(example, 'answer').messages
  const input = {
    messages,
    directory: '/board',
    output: '/board/out',
    preamble: 'skill',
    instructions: '',
  }
  const continued = buildPrompt({ ...input, newConversation: false })
  expect(continued.split('\n')).toEqual([
    JSON.stringify(messages[0]),
    JSON.stringify({
      id: 2,
      type: 'ai',
      message: 'Comparing definitions\nHere are the differences.',
      references: { attachments: ['/board/assets/abc.md'] },
    }),
    'Reply to message 2. Your output folder is "/board/out".',
  ])
  expect(buildPrompt({ ...input, newConversation: true })).toBe(`skill\n${continued}`)
  expect(messages[1]?.references?.attachments).toEqual(['assets/abc.md'])
})

test('Stop wins over partial text, late activity and a late completed stream', async () => {
  const { request, file } = fixture()
  const events: RunEvent[] = []
  const transport = scripted(
    [{ text: 'partial' }, { activity: 'tool' }, { delay: 1000 }],
    [{ activity: 'late' }, { text: 'finished' }],
  )
  const runner = new Runner(transport, 'skill', (_, event) => {
    events.push(event)
    if (event.type === 'status' && event.activity === 'tool') runner.cancel(event.runId)
  })
  await runner.start(request)
  runner.cancel(request.runId)
  expect(events.slice(-2).map((e) => e.type)).toEqual(['status', 'cancelled'])
  expect(events.filter((e) => e.type !== 'status')).toHaveLength(1)
  expect(readFileSync(file, 'utf8')).not.toMatch(/partial|late|finished/)
  expect(runner.recover(request.directory, request.board)).toMatchObject([{ type: 'cancelled' }])
})

test('failure retains only a safe error and a retryable card, never a partial answer', async () => {
  const { request } = fixture()
  const runner = new Runner(scripted([{ text: 'partial' }, { error: 'Oops\nextra' }]), '', () => {})
  await runner.start(request)
  const [result] = runner.recover(request.directory, request.board)
  if (result?.type !== 'failed') throw new Error('Expected failure')
  const { board } = apply(request.board, { type: 'finishRun', result })
  expect(board.runs).toMatchObject([{ status: 'failed', error: /Agent failed/, slot: 2 }])
  expect(board.blocks).toEqual([note])
  expect(apply(board, { type: 'dismissRun', id: request.runId }).board.runs[0]?.status).toBe(
    'cancelled',
  )
})

test('a live run survives switching, and a closed board receives the result after restart', async () => {
  const { request, store } = fixture()
  const runner = new Runner(scripted([{ delay: 5 }, { text: 'reply' }]), '', () => {})
  const task = runner.start(request)
  expect(runner.recover(request.directory, request.board)).toMatchObject([{ type: 'status' }])
  const other = store.create()
  await task
  expect(store.load(other.id)).toEqual(other)
  const reopened = store.load(request.board.id)
  expect(reopened.runs[0]?.status).toBe('running')
  const restarted = new Runner(scripted(), '', () => {})
  const [result] = restarted.recover(request.directory, reopened)
  expect(result).toMatchObject({ type: 'done', text: 'reply', runId: request.runId })
  expect(
    apply(reopened, { type: 'finishRun', result: result as RunResult, position: { x: 1, y: 2 } })
      .board.blocks,
  ).toHaveLength(2)
})

test('missing and unsafe results are never treated as live answers', () => {
  const { request, root } = fixture()
  const runner = new Runner(scripted(), '', () => {})
  expect(runner.recover(request.directory, request.board)).toMatchObject([
    { type: 'failed', error: 'interrupted' },
  ])
  symlinkSync(root, join(request.directory, 'runs', request.runId))
  expect(() => runner.start(request)).toThrow()
  expect(runner.recover(request.directory, request.board)).toMatchObject([
    { type: 'failed', error: /Cannot read/ },
  ])
  expect(existsSync(join(root, 'out'))).toBe(false)
})

test('only the first healthy Claude profile qualifies and an explicit selection cannot fall through', () => {
  const ok = { agent: 'claude' as const, name: 'first', health: 'ok' }
  const list = [{ ...ok, name: 'signed-out-fixture', health: 'auth_expired' }, ok, { ...ok, name: 'other' }]
  expect(chooseProfile(list, 'claude')).toBe('first')
  expect(() => chooseProfile(list, 'claude', 'signed-out-fixture')).toThrow(/signed out/)
  expect(() => chooseProfile(list, 'claude', 'gone')).toThrow(/gone is missing/)
})

test('a stop during open releases the late session without ever sending a prompt', async () => {
  const { request } = fixture()
  const transport = scripted([{ text: 'unexpected' }])
  const session = await transport.open({
    agent: 'claude',
    cwd: request.directory,
    profile: '',
    choice: { login: { kind: 'native' } },
  })
  const prompt = vi.spyOn(session, 'prompt')
  const close = vi.spyOn(session, 'close')
  const runner = new Runner(transport, '', () => {})
  transport.open = async () => {
    runner.cancel(request.runId)
    return session
  }
  await runner.start(request)
  expect(prompt).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledOnce()
  expect(runner.recover(request.directory, request.board)).toMatchObject([{ type: 'cancelled' }])
})

test('recovery rejects a receipt for a different run or board', async () => {
  const { request, file } = fixture()
  const runner = new Runner(scripted([{ text: 'reply' }]), '', () => {})
  await runner.start(request)
  const result = JSON.parse(readFileSync(file, 'utf8'))
  for (const mismatched of [{ runId: 'unrelated' }, { boardId: 'other' }]) {
    writeFileSync(file, JSON.stringify({ ...result, ...mismatched }))
    expect(runner.recover(request.directory, request.board)).toMatchObject([
      { type: 'failed', error: /Cannot read/ },
    ])
  }
})

test('Finder PATH import, missing ark and private launch failures use only stub executables', async () => {
  const { root } = fixture()
  const shell = join(root, 'shell')
  writeFileSync(shell, `#!/bin/sh\necho welcome\necho "TANGENT_PATH=${root}"\n`, { mode: 0o700 })
  vi.stubEnv('SHELL', shell)
  vi.stubEnv('PATH', '/does-not-exist')
  try {
    expect(await loginPath(shell)).toBe(root)
    expect(process.env.PATH).toBe('/does-not-exist')
    await expect(listProfiles(root)).rejects.toThrow(/Ark not installed/)
    writeFileSync(join(root, 'ark'), '#!/bin/sh\necho private-launch-data >&2\nexit 1\n', {
      mode: 0o700,
    })
    await expect(listProfiles(root)).rejects.toThrow(
      /^Ark failed. Check the selected profile and sign-in.$/,
    )
  } finally {
    vi.unstubAllEnvs()
  }
})

test('one stale choice rejects the whole batch before output or sessions', () => {
  const { request, root } = fixture()
  const settings = loadSettings(root)
  const first = request.board.runs[0]
  if (!first) throw new Error('Missing run')
  const runs = [
    { ...first, cwd: request.directory },
    { ...first, cwd: request.directory, id: 'other', agent: 'codex' as const },
  ]
  const runner = new Runner(scripted(), '', () => {})
  const snapshot = { ...request, board: { ...request.board, runs } }
  const ids = runs.map((r) => r.id)
  expect(runner.validateBatch(snapshot, ids, settings)).toEqual(['claude', 'codex'])
  expect(() => runner.validateBatch(snapshot, [first.id, first.id], settings)).toThrow()
  settings.choices.codex.modelId = 'other'
  expect(() => runner.validateBatch(snapshot, ids, settings)).toThrow()
  expect(existsSync(join(request.directory, 'runs', 'fresh'))).toBe(false)
})

test('recovery checks the reserved choice and requires setter evidence for a pinned success', async () => {
  const { request, file } = fixture()
  const runner = new Runner(scripted([{ text: 'ok' }]), '', () => {})
  await runner.start(request)
  const receipt = JSON.parse(readFileSync(file, 'utf8'))
  const pin = { login: { kind: 'native' as const }, modelId: 'default' }
  const pinned = {
    ...request.board,
    runs: request.board.runs.map((run) => ({ ...run, choice: pin })),
  }
  for (const override of [
    {},
    { choice: pin },
    { choice: pin, models: { session: { id: 'something', source: 'setter' } } },
    { choice: pin, profile: 'wrong' },
  ]) {
    writeFileSync(file, JSON.stringify({ ...receipt, ...override }))
    expect(runner.recover(request.directory, pinned)).toMatchObject([
      { type: 'failed', error: /Cannot read/ },
    ])
  }
  const legacy = {
    ...request.board,
    runs: request.board.runs.map((run) => ({ ...run, choice: undefined })),
  }
  writeFileSync(
    file,
    JSON.stringify({
      ...receipt,
      choice: undefined,
      models: undefined,
      origin: undefined,
      profile: 'historical',
    }),
  )
  expect(runner.recover(request.directory, legacy)).toMatchObject([
    { type: 'done', profile: 'historical' },
  ])
  expect(runner.recover(request.directory, pinned)).toMatchObject([{ type: 'failed' }])
})

test('a mismatched reservation or failed save cannot open a session or create output', () => {
  const { request, store, root } = fixture()
  const transport = scripted()
  const open = vi.spyOn(transport, 'open')
  const runner = new Runner(transport, '', vi.fn())
  const board = apply(request.board, { type: 'setInstructions', text: 'New input' }).board
  expect(() => runner.start({ ...request, board })).toThrow(
    'Board instructions changed before launch. Run again.',
  )
  store.save(board)
  const file = join(request.directory, 'board.json')
  const original = readFileSync(file)
  writeFileSync(file, '{')
  expect(() => runner.start({ ...store.snapshot(board.id), runId: request.runId })).toThrow(
    /board.json/,
  )
  expect(open).not.toHaveBeenCalled()
  expect(existsSync(join(root, 'boards', board.id, 'runs', request.runId))).toBe(false)
  writeFileSync(file, original)
  expect(store.snapshot(board.id).board).toEqual(board)
})

test('launch checks current group membership and sends the exact frozen merge transcript', async () => {
  const { store, request } = fixture()
  const board = apply(
    { ...groupBoard(), id: request.board.id },
    {
      type: 'startRun',
      id: 'summary',
      slot: 0,
      agent: 'claude',
      choice: { login: { kind: 'native' } },
      startedAt: note.createdAt,
      blockId: 'T',
      directory: request.directory,
    },
  ).board
  store.save(board)
  const launch = { ...store.snapshot(board.id), runId: 'summary' }
  const prompts: string[] = []
  const runner = new Runner(
    scripted((_, text) => {
      prompts.push(text)
      return [{ text: 'ok' }]
    }),
    'skill',
    () => {},
  )
  const stale = apply(board, { type: 'remove', id: 'm20' }).board
  expect(() => runner.start({ ...launch, board: stale })).toThrow(/path changed before launch/)
  expect(prompts).toEqual([])
  await runner.start(launch)
  const output = join(request.directory, 'runs', 'summary', 'out')
  expect(prompts).toEqual([
    [
      'skill',
      ...transcript(`${request.directory}/`).map((message) => JSON.stringify(message)),
      `Reply to message 22. Your output folder is ${JSON.stringify(output)}.`,
    ].join('\n'),
  ])
})
