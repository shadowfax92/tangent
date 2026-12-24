/** Exercise the complete stream → output folder → receipt → document handoff
 * with a scripted session. Each request gets its own disposable board. */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { checkAnswer, type Probe } from '../../scripts/answers'
import { type Agent, agentIds } from '../../src/agents'
import { apply, parse, pathOf, serialize, type RunEvent } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'
import { drawGroups } from '../../src/canvas/Groups'
import { Runner } from '../../src/runner'
import { scripted } from '../../src/runner/scripted'
import { note } from '../fixtures'

const roots: string[] = []
const skill = readFileSync('src/runner/preamble.md', 'utf8').trim()
const reply = '# Answer\r\n  original text  \n'
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function temporaryStore() {
  const root = mkdtempSync(join(tmpdir(), 'tangent-answer-'))
  roots.push(root)
  return new BoardStore(root, (error) => {
    throw error
  })
}

async function run(write: (out: string) => void, agent: Agent = 'claude', text = reply) {
  const store = temporaryStore()
  const { board } = apply(
    { ...store.create(), blocks: [note, { ...note, id: 'other' }] },
    {
      type: 'startRun',
      blockId: note.id,
      id: 'test',
      agent,
      slot: 1,
      choice: { login: { kind: 'native' } },
      startedAt: note.createdAt,
    },
  )
  store.save(board)
  const snapshot = store.snapshot(board.id)
  const out = join(snapshot.directory, 'runs/test/out')
  const transport = scripted([{ text }])
  const prompts: string[] = []
  const open = transport.open
  transport.open = async (launch, ...rest) => {
    const session = await open(launch, ...rest)
    return {
      ...session,
      prompt(prompt) {
        prompts.push(prompt)
        write(out)
        return session.prompt(prompt)
      },
    }
  }
  const events: RunEvent[] = []
  const runner = new Runner(transport, skill, (_, event) => events.push(event))
  await runner.start({ ...snapshot, runId: 'test' })
  const live = events.filter((event) => event.type !== 'status')
  expect(live).toHaveLength(1)
  // A relaunch with no original files must give the same answer as live IPC.
  rmSync(out, { recursive: true, force: true })
  const [result] = runner.recover(snapshot.directory, board)
  expect(result).toMatchObject(live[0] ?? {})
  if (result?.type !== 'done') throw new Error(JSON.stringify(result))
  const position = (result.blocks ?? [result]).map((_, y) => ({ x: 296, y }))
  const command = { type: 'finishRun' as const, result, position }
  const landed = apply(board, command)
  expect(apply(landed.board, command).board).toBe(landed.board)
  const saved = parse(serialize(landed.board))
  return {
    prompts,
    out,
    board,
    command,
    result,
    saved,
    answers: saved.blocks.slice(2),
    directory: snapshot.directory,
  }
}

function manifest(out: string, blocks: unknown[]) {
  writeFileSync(join(out, 'answer.json'), JSON.stringify({ blocks }))
}

test('the board skill defaults to one Markdown block and reserves splitting for the reader', () => {
  expect(skill).toMatch(/one Markdown block by default/i)
  expect(skill).toContain('400 words')
  expect(skill).toContain('`## `')
  expect(skill).toMatch(/write `answer\.json` only when the reader asks for separate cards/i)
  expect(skill).toMatch(/break it down/i)
  expect(skill).toMatch(/existing reply.*without adding/i)
})

// Drive the opt-in probe through the same output import and recovery as a
// provider run, with no account lookup or paid request.
async function probe(kind: Probe, text: string, write?: (out: string) => void) {
  const transport = scripted(({ scope }) => {
    if (!scope) throw new Error('Missing run folder')
    write?.(join(scope.directory, 'runs', scope.runId, 'out'))
    return [{ text }]
  })
  return checkAnswer('claude', 'scripted', kind, temporaryStore(), transport)
}

test('the plain probe allows up to 400 words on one card', async () => {
  expect(await probe('plain', 'word '.repeat(400))).toMatchObject({ valid: true, words: [400] })
  expect(await probe('plain', 'word '.repeat(401))).toMatchObject({ valid: false })
})

test('the comparison probe expects one Markdown reply with a nonempty image and no manifest', async () => {
  const image = (out: string) => writeFileSync(join(out, 'squares.svg'), '<svg/>')
  expect(await probe('compare', 'Three layouts', image)).toEqual({
    valid: true,
    form: 'text + files',
    words: [2],
    files: ['squares.svg'],
  })
  expect(await probe('compare', 'Layouts')).toMatchObject({ valid: false })
  expect(
    await probe('compare', 'Layouts', (out) => writeFileSync(join(out, 'squares.svg'), '')),
  ).toMatchObject({ valid: false })
  for (const count of [1, 2]) {
    const result = await probe('compare', 'Layouts', (out) => {
      image(out)
      manifest(
        out,
        [
          { id: 'a', text: 'Row', files: ['squares.svg'] },
          { id: 'b', text: 'Grid' },
        ].slice(0, count),
      )
    })
    expect(result).toMatchObject({ valid: false, form: 'answer.json' })
  }
})

test('the breakdown probe requires several cards and rejects a fallback', async () => {
  const split = await probe('breakdown', 'Two layouts', (out) =>
    manifest(out, [
      { id: 'a', text: 'Layouts' },
      { id: 'b', parent: 'a', text: 'Row' },
      { id: 'c', parent: 'a', text: 'Grid' },
    ]),
  )
  expect(split).toMatchObject({ valid: true, form: 'answer.json', words: [1, 1, 1] })
  expect(await probe('breakdown', 'Row and grid')).toMatchObject({ valid: false })
  expect(await probe('breakdown', 'Summary', (out) => manifest(out, []))).toMatchObject({
    valid: false,
    form: 'fallback',
  })
})

test.each(agentIds)(
  '%s gets the shipped skill once, the exact path and only the target footer',
  async (agent) => {
    const { board, prompts, out, answers } = await run(() => {}, agent)
    expect(skill.split(/\s+/).length).toBeLessThanOrEqual(350)
    expect(prompts).toEqual([
      [
        skill,
        JSON.stringify(pathOf(board, note.id).messages[0]),
        `Reply to message 1. Your output folder is ${JSON.stringify(out)}.`,
      ].join('\n'),
    ])
    expect(answers).toMatchObject([{ title: 'Answer', text: '  original text  \n', files: [] }])
  },
)

test('plain replies attach every file, including nested files, from the launching board', async () => {
  const { directory, answers, result } = await run((out) => {
    mkdirSync(join(out, 'details'))
    writeFileSync(join(out, 'pic.svg'), '<svg/>')
    writeFileSync(join(out, 'details/page.html'), 'page')
    writeFileSync(join(out, 'notes.md'), 'notes')
  })
  expect(result.warning).toBeUndefined()
  const files = answers[0]?.files ?? []
  expect(files.map((f) => f.mediaType).sort()).toEqual([
    'image/svg+xml',
    'text/html',
    'text/markdown',
  ])
  for (const file of files) expect(file.path).toMatch(/^assets\/[a-f0-9]{64}\./)
  expect(files.map((f) => readFileSync(join(directory, f.path), 'utf8')).sort()).toEqual([
    '<svg/>',
    'notes',
    'page',
  ])
})

const tree = [
  { id: 'question', title: 'Map', text: 'Summary.', files: ['a.md', 'b.svg'] },
  { id: 'b', parent: 'question', text: '# Branch\nFirst' },
  { id: 'c', parent: 'question', text: 'Second' },
  { id: 'd', parent: 'b', text: 'Nested', files: ['a.md'] },
  { id: 'e', text: 'Another root' },
]
function writeTree(out: string) {
  writeFileSync(join(out, 'a.md'), 'Notes')
  writeFileSync(join(out, 'b.svg'), '<svg/>')
  manifest(out, tree)
}

test('local ids become a depth-first forest with one run, ordered files and no sibling context', async () => {
  const { saved, answers, result } = await run(writeTree, 'agy', '')
  expect(result.warning).toBeUndefined()
  expect(answers.map((block) => block.text)).toEqual([
    'Summary.',
    'First',
    'Nested',
    'Second',
    'Another root',
  ])
  expect(answers[0]).toMatchObject({ title: 'Map', files: [{ name: 'a.md' }, { name: 'b.svg' }] })
  expect(answers[1]?.title).toBe('Branch')
  expect(answers[2]?.files[0]).toEqual(answers[0]?.files[0])
  expect(answers.every((block) => block.runId === 'test' && block.unread)).toBe(true)
  expect(saved.runs).toMatchObject([
    { status: 'done', outputs: answers.map((block) => ({ blockId: block.id, rev: 1 })) },
  ])
  expect(saved.arrows.map(({ from }) => from)).toEqual([
    note.id,
    answers[0]?.id,
    answers[1]?.id,
    answers[0]?.id,
    note.id,
  ])
  expect(pathOf(saved, answers[2]?.id ?? '').messages.map((message) => message.message)).toEqual([
    note.text,
    'Map\nSummary.',
    'Branch\nFirst',
    'Nested',
  ])
})

test.each([1, 5])('all %i outputs join a collapsed group in a single undo step', async (count) => {
  const { board, command } = await run(count === 1 ? () => {} : writeTree)
  const collapsed = apply(board, { type: 'group', id: 'g', blockIds: [note.id, 'other'] }).board
  const landed = apply(collapsed, command)
  const after = landed.board
  expect(after.groups[0]?.blockIds).toEqual(after.blocks.map(({ id }) => id))
  const projection = drawGroups(after, () => ({ width: 264, height: 46 }))
  expect(projection.memberToCard.size).toBe(count + 2)
  expect([...projection.cards.values()]).toMatchObject([
    { unread: true, status: `${count + 2} blocks · all done` },
  ])
  const undone = apply(after, landed.undo)
  expect(undone.board.groups).toEqual(collapsed.groups)
  expect(undone.board.blocks).toEqual(board.blocks)
  expect(undone.board.arrows).toEqual([])
  expect(undone.board.runs[0]?.status).toBe('done')
  expect(apply(undone.board, undone.undo).board).toEqual(after)
})

const first = { id: 'first', text: 'Not a partial answer' }
const withFile = (file: string) => [first, { id: 'child', text: 'Child', files: ['ok.md', file] }]
test.each([
  ['bad JSON', '{', /valid JSON/],
  ['bad shape', [{ id: 'a', text: 3 }], /blocks.0.text/],
  ['empty', [], /blocks/],
  ['unknown parent', [{ ...first, parent: note.id }], /earlier block/],
  ['forward parent', [{ id: 'b', text: '', parent: 'first' }, first], /earlier block/],
  ['repeated id', [first, first], /duplicate/i],
  [
    'too many blocks',
    Array.from({ length: 13 }, (_, id) => ({ id: String(id), text: '' })),
    /12 blocks/,
  ],
  ['traversal', withFile('nested/../ok.md'), /without ".."/],
  ['absolute', withFile('/outside'), /relative/],
  ['missing', withFile('missing.md'), /missing/i],
  ['directory', withFile('nested'), /regular file/],
  ['link outside', withFile('link.md'), /outside/],
  ['oversized', withFile('big'), /25 MB/],
] as const)('falls back on %s and keeps usable files', async (label, input, warning) => {
  const { result, answers, saved, directory } = await run((out) => {
    mkdirSync(join(out, 'nested'))
    writeFileSync(join(out, 'ok.md'), 'safe')
    if (label === 'link outside') {
      writeFileSync(join(out, '../outside.md'), 'outside')
      symlinkSync('../outside.md', join(out, 'link.md'))
    }
    if (label === 'oversized') {
      writeFileSync(join(out, 'big'), '')
      truncateSync(join(out, 'big'), 25 * 1024 * 1024 + 1)
    }
    writeFileSync(
      join(out, 'answer.json'),
      typeof input === 'string' ? input : JSON.stringify({ blocks: input }),
    )
  })
  expect(result.warning).toMatch(warning)
  expect(saved.runs[0]?.error).toBe(result.warning)
  expect(answers).toMatchObject([
    { title: 'Answer', text: '  original text  \n', files: [{ name: 'ok.md' }] },
  ])
  expect(readdirSync(join(directory, 'assets'))).toHaveLength(1)
})

test('the manifest and the output directory cannot redirect reads outside the run', async () => {
  for (const target of ['manifest', 'folder']) {
    const { answers, result } = await run((out) => {
      writeFileSync(join(out, '../private'), 'outside')
      if (target === 'manifest') symlinkSync('../private', join(out, 'answer.json'))
      else {
        rmSync(out, { recursive: true })
        symlinkSync('..', out)
      }
    })
    expect(result.warning).toMatch(/outside|output folder/)
    expect(answers).toMatchObject([{ files: [] }])
  }
})

test('the limit admits a twelve-block chain and a file link resolved inside the output folder', async () => {
  const { answers, result } = await run((out) => {
    mkdirSync(join(out, 'nested'))
    writeFileSync(join(out, 'nested/page.md'), 'linked')
    symlinkSync('nested/page.md', join(out, 'inside.md'))
    manifest(
      out,
      Array.from({ length: 12 }, (_, index) => ({
        id: String(index),
        parent: index ? String(index - 1) : undefined,
        text: 'Part',
        files: index ? [] : ['inside.md'],
      })),
    )
  })
  expect(result.warning).toBeUndefined()
  expect(answers).toHaveLength(12)
  expect(answers[0]?.files).toMatchObject([{ name: 'inside.md' }])
})

test('plain output skips an escaping directory link but keeps its other files', async () => {
  const { answers, result } = await run((out) => {
    symlinkSync('..', join(out, 'outside'))
    writeFileSync(join(out, 'ok.md'), 'available')
  })
  expect(result.warning).toMatch(/outside/)
  expect(answers).toMatchObject([{ files: [{ name: 'ok.md' }] }])
})
