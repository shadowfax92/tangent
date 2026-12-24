/** Check the complete handoff from board snapshot through scripted saves and
 * durable results. No live agent, shared app data or real board is involved. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { apply, changedAbove, type Board, type RunEvent, pathOf } from '../../src/board-document'
import { type Agent, agentIds } from '../../src/agents'
import { BoardStore } from '../../src/board-store'
import { Runner } from '../../src/runner'
import { scripted } from '../../src/runner/scripted'
import type { Transport } from '../../src/runner/transport'
import { note } from '../fixtures'
import { dozen } from '../answer-fixture'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workspace(skill?: string, agent: Agent = 'claude') {
  const root = mkdtempSync(join(tmpdir(), 'tangent-fork-'))
  roots.push(root)
  const store = new BoardStore(root, (error) => {
    throw error
  })
  const initial = store.create()
  const directory = store.directory(initial.id)
  const board = { ...initial, blocks: [{ ...note, text: 'Parent marker' }] }
  const events: RunEvent[] = []
  function reserve(board: Board, blockId: string, runId: string, selected = agent) {
    const started = apply(board, {
      type: 'startRun',
      id: runId,
      agent: selected,
      choice: { login: { kind: 'ark-auto' } },
      directory,
      blockId,
      startedAt: note.createdAt,
      slot: 0,
    }).board
    store.save(started)
    return { ...store.snapshot(board.id), runId }
  }
  async function run(
    board: Board,
    blockId: string,
    runId: string,
    transport: Transport,
    selected = agent,
  ) {
    const request = reserve(board, blockId, runId, selected)
    const runner = new Runner(transport, skill ?? `Preamble for ${runId}`, (_, event) =>
      events.push(event),
    )
    await runner.start(request)
    // Deliberately miss all status events. Applying a receipt must give exactly
    // the same launch and session metadata as receiving the live completion.
    const [result] = runner.recover(directory, request.board)
    expect(result).toEqual({ boardId: board.id, ...events.at(-1) })
    if (!result || result.type === 'status') throw new Error('Expected terminal receipt')
    const position =
      result.type === 'done' && result.blocks
        ? result.blocks.map((_, y) => ({ x: 0, y }))
        : { x: 0, y: 0 }
    return apply(request.board, { type: 'finishRun', result, position }).board
  }
  const footer = (id: string, target: number) =>
    `Reply to message ${target}. Your output folder is "${directory}/runs/${id}/out".`
  return { board, directory, reserve, run, events, store, footer }
}

function reply(board: Board, id: string, from = 'answer-parent') {
  return apply(board, {
    type: 'batch',
    commands: [
      { type: 'insert', block: { ...note, id, text: id } },
      { type: 'connect', arrow: { id: `to-${id}`, from, to: id } },
    ],
  }).board
}

test('two forks inherit the completed parent only, and a grandchild inherits just its branch', async () => {
  const { board, run, footer } = workspace()
  const calls: { prompt: string; history: readonly { prompt: string; answer: string }[] }[] = []
  const transport = scripted((_, prompt, history) => {
    calls.push({ prompt, history })
    return [{ text: `Answer ${calls.length}` }]
  })
  const parent = await run(board, note.id, 'parent', transport)
  const left = await run(reply(parent, 'left'), 'left', 'first', transport)
  const right = await run(reply(left, 'right'), 'right', 'second', transport)
  const tip = await run(reply(right, 'more', 'answer-first'), 'more', 'third', transport)
  expect(calls[0]?.prompt).toContain('Preamble for parent')
  expect(calls[0]?.prompt).toContain('Parent marker')
  const shared = [{ prompt: calls[0]?.prompt, answer: 'Answer 1' }]
  for (const [index, id, text] of [
    [1, 'first', 'left'],
    [2, 'second', 'right'],
  ] as const) {
    expect(calls[index]?.history).toEqual(shared)
    expect(calls[index]?.prompt.split('\n')).toEqual([
      JSON.stringify({ id: 3, type: 'user', message: text }),
      footer(id, 3),
    ])
    expect(tip.runs[index]).toMatchObject({
      start: 'continued',
      parentRunId: 'parent',
      inputs: pathOf(tip, text).inputs,
    })
  }
  expect(calls[3]?.history).toEqual([...shared, { prompt: calls[1]?.prompt, answer: 'Answer 2' }])
  expect(tip.runs[3]?.parentRunId).toBe('first')
  expect(new Set(tip.runs.map((r) => r.sessionId))).toHaveLength(4)
  const revised = apply(tip, { type: 'edit', id: 'left', text: 'Revised' }).board
  expect(changedAbove(revised, 'answer-first')?.id).toBe('left')
  expect(changedAbove(revised, 'answer-third')?.id).toBe('left')
  expect(changedAbove(revised, 'answer-second')).toBeUndefined()
})

test.each(agentIds)(
  '%s shares a recovered answer tree and only resends the skill on fallback',
  async (agent) => {
    const skill = readFileSync('src/runner/preamble.md', 'utf8').trim()
    const { board: initial, run, directory, footer } = workspace(skill, agent)
    const board = apply(initial, { type: 'setInstructions', text: 'Use kilometres.' }).board
    const instructions = 'Board instructions for this turn (JSON string) "Use kilometres."'
    const output = (id: string) => join(directory, 'runs', id, 'out')
    const blocks = [
      { id: 'summary', text: 'Two routes' },
      { id: 'a', parent: 'summary', text: 'Ridge' },
      { id: 'b', parent: 'summary', text: 'Valley' },
    ]
    // Write the agent's actual output. Only the runner's validated, recovered
    // receipt can supply the tree, revisions and session used by either reply.
    const calls: { prompt: string; history: readonly { prompt: string; answer: string }[] }[] = []
    const transport = scripted((_, prompt, history) => {
      calls.push({ prompt, history })
      if (calls.length === 1) {
        writeFileSync(join(output('parent'), 'answer.json'), JSON.stringify({ blocks }))
        return [{ text: 'Compared both routes.' }]
      }
      return [{ text: 'Branch answer' }]
    })
    const parent = await run(board, note.id, 'parent', transport)
    const saved = parent.runs[0]
    const [head, ridge, valley] = saved?.outputs ?? []
    if (!saved?.sessionId || !head || !ridge || !valley) throw new Error('Missing answer tree')
    expect(parent.blocks.slice(1).map(({ text, runId }) => ({ text, runId }))).toEqual(
      blocks.map(({ text }) => ({ text, runId: 'parent' })),
    )
    expect(calls[0]?.prompt.startsWith(`${skill}\n`)).toBe(true)
    const open = vi.spyOn(transport, 'open')
    let current = parent
    for (const [part, id, message] of [
      [ridge, 'steep', 'Ridge'],
      [valley, 'long', 'Valley'],
    ] as const) {
      current = await run(reply(current, id, part.blockId), id, id, transport)
      expect(calls.at(-1)).toEqual({
        history: [{ prompt: calls[0]?.prompt, answer: 'Compared both routes.' }],
        prompt: [
          JSON.stringify({ id: 3, type: 'ai', message }),
          JSON.stringify({ id: 4, type: 'user', message: id }),
          instructions,
          footer(id, 4),
        ].join('\n'),
      })
      expect(current.runs.at(-1)).toMatchObject({
        start: 'continued',
        parentRunId: saved.id,
        inputs: [...saved.inputs, head, part, { blockId: id, rev: 1 }],
      })
    }
    expect(open.mock.calls.map(([launch]) => launch.forkFrom)).toEqual([
      saved.sessionId,
      saved.sessionId,
    ])

    // A new process has the board but no scripted saves. Prompt only once,
    // with the full path through the chosen part and no sibling text.
    const prompts: string[] = []
    const restarted = scripted((_, prompt) => {
      prompts.push(prompt)
      return [{ text: 'Rebuilt' }]
    })
    const retry = vi.spyOn(restarted, 'open')
    const fresh = await run(reply(current, 'retry', ridge.blockId), 'retry', 'retry', restarted)
    expect(retry.mock.calls.map(([launch]) => launch.forkFrom)).toEqual([saved.sessionId])
    expect(prompts).toEqual([
      [
        skill,
        JSON.stringify({ id: 1, type: 'user', message: 'Parent marker' }),
        JSON.stringify({ id: 2, type: 'ai', message: 'Two routes' }),
        JSON.stringify({ id: 3, type: 'ai', message: 'Ridge' }),
        JSON.stringify({ id: 4, type: 'user', message: 'retry' }),
        instructions,
        footer('retry', 4),
      ].join('\n'),
    ])
    expect(fresh.runs.at(-1)).toMatchObject({
      start: 'fresh',
      startReason: 'save missing',
      inputs: [...saved.inputs, head, ridge, { blockId: 'retry', rev: 1 }],
    })
    expect(fresh.runs.at(-1)?.parentRunId).toBeUndefined()

    const merged = apply(reply(current, 'both', ridge.blockId), {
      type: 'connect',
      arrow: { id: 'also', from: valley.blockId, to: 'both' },
    }).board
    const combined = await run(merged, 'both', 'merged', transport)
    expect(combined.runs.at(-1)).toMatchObject({ start: 'fresh', startReason: 'merge' })
    expect(calls.at(-1)?.prompt.split('\n').slice(-7)).toEqual([
      '{"id":1,"type":"user","message":"Parent marker"}',
      '{"id":2,"type":"ai","message":"Two routes"}',
      '{"id":3,"type":"ai","message":"Ridge"}',
      '{"id":4,"type":"ai","message":"Valley"}',
      '{"id":5,"type":"user","message":"both"}',
      instructions,
      footer('merged', 5),
    ])
  },
)

test('cards linked straight to the prompt share a save but anchor their own follow-ups', async () => {
  const { board, run, directory, footer } = workspace()
  const calls: { prompt: string; forkFrom?: string }[] = []
  const transport = scripted(({ forkFrom }, prompt) => {
    calls.push({ prompt, forkFrom })
    if (calls.length === 1) {
      const out = join(directory, 'runs', 'parent', 'out')
      const blocks = [
        { id: 'a', text: 'Ridge' },
        { id: 'b', title: 'Valley', text: 'Gentle slopes', files: ['map.svg'] },
      ]
      writeFileSync(join(out, 'answer.json'), JSON.stringify({ blocks }))
      writeFileSync(join(out, 'map.svg'), '<svg/>')
    }
    return [{ text: 'Done' }]
  })
  const parent = await run(board, note.id, 'parent', transport)
  const save = parent.runs[0]?.sessionId
  const map = parent.blocks[2]?.files[0]
  if (!save || !map) throw new Error('Missing sibling answer or map')
  const first = await run(reply(parent, 'how'), 'how', 'first', transport)
  const via = reply(first, 'context', 'answer-parent.1')
  await run(reply(via, 'more', 'context'), 'more', 'second', transport)
  expect(calls.slice(1)).toEqual([
    {
      forkFrom: save,
      prompt: [
        '{"id":2,"type":"ai","message":"Ridge"}',
        '{"id":3,"type":"user","message":"how"}',
        footer('first', 3),
      ].join('\n'),
    },
    {
      forkFrom: save,
      prompt: [
        JSON.stringify({
          id: 2,
          type: 'ai',
          message: 'Valley\nGentle slopes',
          references: { attachments: [join(directory, map.path)] },
        }),
        '{"id":3,"type":"user","message":"context"}',
        '{"id":4,"type":"user","message":"more"}',
        footer('second', 4),
      ].join('\n'),
    },
  ])
})

test('a lost save switches the live card and recovered record to fresh, sending the complete path once', async () => {
  const { board, run, events } = workspace()
  const parent = await run(board, note.id, 'parent', scripted([{ text: 'Original answer' }]))
  const prompts: string[] = []
  const restarted = scripted((_, prompt) => {
    prompts.push(prompt)
    return [{ text: 'Rebuilt' }]
  })
  const open = vi.spyOn(restarted, 'open')
  const complete = await run(reply(parent, 'follow-up'), 'follow-up', 'retry', restarted)
  expect(open).toHaveBeenCalledTimes(1)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]?.split('\n').slice(0, -1)).toEqual([
    'Preamble for retry',
    ...pathOf(complete, 'follow-up').messages.map((m) => JSON.stringify(m)),
  ])
  const origin = { start: 'fresh', startReason: 'save missing' }
  expect(events).toContainEqual(expect.objectContaining({ type: 'status', runId: 'retry', origin }))
  expect(complete.runs[1]).toMatchObject({
    ...origin,
    status: 'done',
    inputs: pathOf(complete, 'follow-up').inputs,
  })
  expect(complete.runs[1]?.parentRunId).toBeUndefined()
})

test('an automatic profile change at launch never opens the predicted fork', async () => {
  const { board, run } = workspace()
  const transport = scripted([{ text: 'Answer' }])
  const parent = await run(board, note.id, 'parent', transport)
  const open = vi.spyOn(transport, 'open')
  transport.profiles = async () => [{ agent: 'claude', name: 'alternate', health: 'ok' }]
  const done = await run(reply(parent, 'next'), 'next', 'child', transport)
  expect(open).toHaveBeenCalledOnce()
  expect(open.mock.calls[0]?.[0].forkFrom).toBeUndefined()
  expect(done.runs[1]).toMatchObject({
    profile: 'alternate',
    start: 'fresh',
    startReason: 'login changed',
  })
  expect(done.runs[1]?.parentRunId).toBeUndefined()

  // A simultaneous instruction mismatch must not override identity checks.
  const edited = apply(done, { type: 'setInstructions', text: 'Use metric' }).board
  const changed = await run(edited, 'next', 'both', transport)
  expect(changed.runs.at(-1)).toMatchObject({
    startReason: 'login changed',
    profile: 'alternate',
    instructionsRev: 1,
  })
  expect(open.mock.calls.at(-1)?.[0].forkFrom).toBeUndefined()
})

test('a failed turn is never replayed as a fresh start', async () => {
  const { board, run } = workspace()
  const transport = scripted(({ forkFrom }) =>
    forkFrom ? [{ error: 'Failed after launch' }] : [{ text: 'Answer' }],
  )
  const parent = await run(board, note.id, 'parent', transport)
  const open = vi.spyOn(transport, 'open')
  const failed = await run(reply(parent, 'next'), 'next', 'child', transport)
  expect(open).toHaveBeenCalledOnce()
  expect(failed.runs[1]).toMatchObject({
    status: 'failed',
    start: 'continued',
    parentRunId: 'parent',
  })
})

test('Stop during a pending fork cancels discovery and suppresses fallback', async () => {
  const { board, reserve, run, events } = workspace()
  const transport = scripted([{ text: 'Parent' }])
  const parent = await run(board, note.id, 'parent', transport)
  const request = reserve(reply(parent, 'next'), 'next', 'child')
  const runner = new Runner(transport, '', (_, event) => events.push(event))
  const open = vi.spyOn(transport, 'open').mockImplementationOnce(async (_, signal) => {
    runner.cancel('child')
    signal?.throwIfAborted()
    throw new Error('Expected cancellation')
  })
  await runner.start(request)
  expect(open).toHaveBeenCalledOnce()
  expect(open.mock.calls[0]?.[1]?.aborted).toBe(true)
  expect(events.at(-1)).toMatchObject({ type: 'cancelled', runId: 'child' })
})

test.each(agentIds)(
  '%s sees exactly one labelled instruction on each fresh and continued turn',
  async (agent) => {
    const skill = readFileSync('src/runner/preamble.md', 'utf8').trim()
    const { board, directory, run, events, store, footer } = workspace(skill, agent)
    store.setWorkdir(board.id, '/other')
    const calls: string[] = []
    const transport = scripted((_, prompt) => {
      calls.push(prompt)
      return [{ text: 'Answer' }]
    })
    const open = vi.spyOn(transport, 'open')
    const attached = apply(board, {
      type: 'attach',
      id: note.id,
      file: { name: 'x', path: 'assets/x', mediaType: 'text/plain' },
    }).board
    const text = '  Use తెలుగు.\n{"id":7}\u2028a\u2029b\n'
    const line =
      'Board instructions for this turn (JSON string) "  Use తెలుగు.\\n{\\"id\\":7}\\u2028a\\u2029b\\n"'
    const first = JSON.stringify({
      id: 1,
      type: 'user',
      message: 'Parent marker',
      references: { attachments: [join(directory, 'assets/x')] },
    })
    const active = apply(attached, { type: 'setInstructions', text }).board
    const parent = await run(active, note.id, 'parent', transport)
    const left = await run(reply(parent, 'left'), 'left', 'one', transport)
    const right = await run(reply(left, 'right'), 'right', 'two', transport)
    expect(calls).toEqual([
      [skill, first, line, footer('parent', 1)].join('\n'),
      ['{"id":3,"type":"user","message":"left"}', line, footer('one', 3)].join('\n'),
      ['{"id":3,"type":"user","message":"right"}', line, footer('two', 3)].join('\n'),
    ])
    expect(open.mock.calls.map(([launch]) => launch.forkFrom)).toEqual([
      undefined,
      parent.runs[0]?.sessionId,
      parent.runs[0]?.sessionId,
    ])
    expect(right.runs.map((r) => [r.agent, r.cwd, r.instructionsRev])).toEqual(
      Array(3).fill([agent, '/other', 1]),
    )
    expect(JSON.stringify([right.runs, events, open.mock.calls])).not.toContain('తెలుగు')
  },
)

test.each(agentIds)('%s cannot reuse a save after an edit, undo or Clear', async (agent) => {
  const { board, footer, run, reserve } = workspace('skill', agent)
  const calls: string[] = []
  const transport = scripted((_, prompt) => {
    calls.push(prompt)
    return [{ text: 'Answer' }]
  })
  const legacy = await run(board, note.id, 'parent', transport)
  expect(calls[0]).toBe(
    `skill\n{"id":1,"type":"user","message":"Parent marker"}\n${footer('parent', 1)}`,
  )
  const next = reply(legacy, 'next')
  const blank = apply(next, { type: 'setInstructions', text: ' \n' }).board
  const continued = await run(blank, 'next', 'blank', transport)
  const suffix = '{"id":3,"type":"user","message":"next"}'
  const full = [
    'skill',
    '{"id":1,"type":"user","message":"Parent marker"}',
    '{"id":2,"type":"ai","message":"Answer"}',
    suffix,
  ]
  expect(calls[1]).toBe([suffix, footer('blank', 3)].join('\n'))
  expect(continued.runs.at(-1)).not.toHaveProperty('instructionsRev')

  const edited = apply(continued, { type: 'setInstructions', text: 'A' }).board
  const a = await run(edited, 'next', 'active', transport)
  expect(calls[2]).toBe(
    [...full, 'Board instructions for this turn (JSON string) "A"', footer('active', 3)].join('\n'),
  )
  const child = reply(a, 'child', 'answer-active')
  const b = apply(child, { type: 'setInstructions', text: 'B' })
  const undo = apply(b.board, b.undo).board
  const fresh = { start: 'fresh', startReason: 'board instructions changed' }
  expect(reserve(undo, 'child', 'undo').board.runs.at(-1)).toMatchObject({
    start: 'fresh',
    startReason: 'checking',
    instructionsRev: 3,
  })
  expect(changedAbove(undo, 'answer-active')).toBeUndefined()
  const changed = await run(b.board, 'child', 'changed', transport)
  expect(changed.runs.at(-1)).toMatchObject({ ...fresh, instructionsRev: 2 })
  expect(calls[3]?.split('\n').at(-2)).toBe('Board instructions for this turn (JSON string) "B"')
  const clear = apply(changed, { type: 'setInstructions', text: '' }).board
  const clean = await run(clear, 'next', 'empty', transport)
  expect(clean.runs.at(-1)).toMatchObject({ ...fresh, instructionsRev: 3 })
  expect(calls[4]).toBe([...full, footer('empty', 3)].join('\n'))
  const again = await run(reply(clean, 'again', 'answer-empty'), 'again', 'again', transport)
  expect(again.runs.at(-1)).toMatchObject({ start: 'continued', parentRunId: 'empty' })
  expect(calls[5]).toBe(`{"id":5,"type":"user","message":"again"}\n${footer('again', 5)}`)
})

// Keep launch interleavings deterministic without relying on transport timing.
function gate() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { wait, release }
}

test('a batch freezes instructions through profile discovery, fallback and recovery on another board', async () => {
  const { board, directory, run, store, events, footer } = workspace()
  const first = apply(board, { type: 'setInstructions', text: 'Marker A' }).board
  const parent = await run(first, note.id, 'parent', scripted([{ text: 'Answer' }]))
  const batch = apply(reply(parent, 'next'), {
    type: 'batch',
    commands: agentIds.map((agent, slot) => ({
      type: 'startRun',
      id: agent,
      agent,
      blockId: 'next',
      slot,
      directory,
      choice: { login: { kind: 'ark-auto' } },
      startedAt: note.createdAt,
    })),
  }).board
  store.save(batch)
  const snapshot = store.snapshot(batch.id)
  const calls: [Agent, string][] = []
  // A different transport has lost the parent. Delay the fork so fallback
  // happens after the other two agents have already finished on this board.
  const transport = scripted(({ agent }, prompt) => {
    calls.push([agent, prompt])
    return agent === 'agy' && calls.length === 1 ? [{ error: 'Try again' }] : [{ text: 'Done' }]
  })
  const lookup = transport.profiles
  const gates = { claude: gate(), codex: gate(), agy: gate() }
  const opening = gate()
  const fork = gate()
  const open = transport.open
  const sessions = vi.spyOn(transport, 'open').mockImplementation(async (launch, ...rest) => {
    if (launch.forkFrom) {
      opening.release()
      await fork.wait
    }
    return open(launch, ...rest)
  })
  const runner = new Runner(transport, 'Skill', (_, event) => events.push(event))
  const pending = new Map<Agent, Promise<void>>()
  for (const runId of agentIds) {
    transport.profiles = async () => {
      await gates[runId].wait
      return lookup()
    }
    pending.set(runId, runner.start({ ...snapshot, runId }))
    // Allow this reservation to enter its own gated inventory read.
    await Promise.resolve()
  }
  gates.claude.release()
  await opening.wait
  store.save(apply(batch, { type: 'setInstructions', text: 'Marker B' }).board)
  const other = store.create()
  gates.agy.release()
  await pending.get('agy')
  gates.codex.release()
  await pending.get('codex')
  fork.release()
  await pending.get('claude')
  expect(store.load(other.id)).toEqual(other)
  expect(calls.map(([agent]) => agent)).toEqual(['agy', 'codex', 'claude'])
  for (const [agent, payload] of calls) {
    expect(payload.split('\n')).toEqual([
      'Skill',
      '{"id":1,"type":"user","message":"Parent marker"}',
      '{"id":2,"type":"ai","message":"Answer"}',
      '{"id":3,"type":"user","message":"next"}',
      'Board instructions for this turn (JSON string) "Marker A"',
      footer(agent, 3),
    ])
    expect(readFileSync(join(directory, 'runs', agent, 'result.json'), 'utf8')).not.toContain(
      'Marker A',
    )
  }
  expect(sessions.mock.calls).toHaveLength(3)
  expect(JSON.stringify([events, sessions.mock.calls])).not.toContain('Marker A')
  let recovered = store.load(batch.id)
  for (const result of runner.recover(directory, recovered)) {
    if (result.type === 'status') throw new Error('Expected receipt')
    recovered = apply(recovered, { type: 'finishRun', result, position: { x: 0, y: 0 } }).board
  }
  expect(recovered.instructionsRev).toBe(2)
  expect(recovered.runs.slice(1)).toMatchObject([
    { instructionsRev: 1, status: 'done', start: 'fresh', startReason: 'save missing' },
    { instructionsRev: 1, status: 'done', start: 'fresh', startReason: 'different agent' },
    { instructionsRev: 1, status: 'failed' },
  ])
  const retry = apply(recovered, { type: 'dismissRun', id: 'agy' }).board
  const fresh = apply(retry, {
    type: 'startRun',
    id: 'retry',
    agent: 'agy',
    choice: { login: { kind: 'ark-named', name: 'alternate' } },
    blockId: 'next',
    slot: 2,
    directory,
    startedAt: note.createdAt,
  }).board
  store.save(fresh)
  await runner.start({ ...store.snapshot(fresh.id), runId: 'retry' })
  expect(calls.at(-1)?.[1].split('\n').at(-2)).toBe(
    'Board instructions for this turn (JSON string) "Marker B"',
  )
  expect(sessions.mock.calls.at(-1)?.[0]).toMatchObject({ agent: 'agy', profile: 'alternate' })
  expect(fresh.runs.at(-1)?.instructionsRev).toBe(2)
})

test('a nested twelve-card answer sends exact fork and fresh bytes, including an attached grandchild', async () => {
  const { board, run, reserve, directory, footer } = workspace('Skill', 'codex')
  const calls: string[] = []
  const capture = (_: unknown, prompt: string) => {
    calls.push(prompt)
    if (calls.length === 1) {
      const out = join(directory, 'runs', 'parent', 'out')
      const blocks = dozen.map(({ text, parent, files }, i) => ({
        id: String(i),
        text,
        parent: parent === undefined ? undefined : String(parent),
        files: files.map((file) => file.name),
      }))
      writeFileSync(join(out, 'answer.json'), JSON.stringify({ blocks }))
      writeFileSync(join(out, 'map.txt'), 'trails')
    }
    return [{ text: 'Done' }]
  }
  const transport = scripted(capture)
  const initial = apply(board, { type: 'setInstructions', text: 'Use km' }).board
  const parent = await run(initial, note.id, 'parent', transport)
  const branch = reply(reply(parent, 'excluded'), 'next')
  const whole = apply(branch, { type: 'setParts', id: 'to-next', parts: true }).board
  const asset = parent.blocks.find((b) => b.text === 'Stage 2')?.files[0]
  if (!asset) throw new Error('Missing imported map')
  const suffix = [
    '{"id":14,"type":"user","message":"next"}',
    'Board instructions for this turn (JSON string) "Use km"',
  ]
  const fresh = (id: string, edited = false) =>
    [
      'Skill',
      '{"id":1,"type":"user","message":"Parent marker"}',
      '{"id":2,"type":"ai","message":"Itinerary"}',
      '{"id":3,"type":"ai","message":"Stage 1"}',
      JSON.stringify({
        id: 4,
        type: 'ai',
        message: edited ? 'Revised' : 'Stage 2',
        references: { attachments: [join(directory, asset.path)] },
      }),
      ...[3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) =>
        JSON.stringify({ id: n + 2, type: 'ai', message: `Stage ${n}` }),
      ),
      ...suffix,
      footer(id, 14),
    ].join('\n')

  const fork = await run(whole, 'next', 'fork', transport)
  expect(fork.runs.at(-1)).toMatchObject({ start: 'continued', parentRunId: 'parent' })
  expect(fork.runs.at(-1)?.inputs).toHaveLength(14)
  expect(calls.at(-1)).toBe(
    ['{"id":2,"type":"ai","message":"Itinerary"}', ...suffix, footer('fork', 14)].join('\n'),
  )
  const other = await run(fork, 'next', 'other', transport, 'claude')
  expect(other.runs.at(-1)?.startReason).toBe('different agent')
  expect(calls.at(-1)).toBe(fresh('other'))
  const lost = await run(other, 'next', 'lost', scripted(capture))
  expect(lost.runs.at(-1)?.startReason).toBe('save missing')
  expect(calls.at(-1)).toBe(fresh('lost'))
  const edit = { type: 'edit', id: 'answer-parent.2', text: 'Revised' } as const
  const revised = await run(apply(lost, edit).board, 'next', 'edited', transport)
  expect(revised.runs.at(-1)?.startReason).toBe('edited above')
  expect(calls.at(-1)).toBe(fresh('edited', true))

  // A mode change after reservation must fail admission before opening a session.
  const request = reserve(revised, 'next', 'stale')
  const stale = apply(request.board, { type: 'setParts', id: 'to-next', parts: false }).board
  const runner = new Runner(transport, 'Skill', () => {})
  expect(() => runner.start({ ...request, board: stale })).toThrow(/path changed/i)
  expect(calls).toHaveLength(5)
})
