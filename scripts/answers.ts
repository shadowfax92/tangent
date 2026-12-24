/** Opt-in, fresh board runs through the production runner. Only the shape,
 * word counts and synthetic attachment names leave the temporary board. */
import { readFileSync, statSync } from 'node:fs'
import type { Agent } from '../src/agents'
import { apply } from '../src/board-document'
import type { BoardStore } from '../src/board-store'
import { Runner } from '../src/runner'
import type { Transport } from '../src/runner/transport'

export const probes = {
  plain: 'What is a bookmark in a book?',
  compare: 'Compare three ways to arrange six squares on a page and show it.',
}

export async function checkAnswer(
  agent: Agent,
  profile: string,
  kind: keyof typeof probes,
  store: BoardStore,
  transport: Transport,
) {
  const startedAt = new Date().toISOString()
  const runId = crypto.randomUUID()
  const { board } = apply(store.create(), {
    type: 'batch',
    commands: [
      {
        type: 'insert',
        block: {
          id: 'prompt',
          author: 'user',
          text: probes[kind],
          createdAt: startedAt,
          x: 0,
          y: 0,
          files: [],
          rev: 1,
        },
      },
      {
        type: 'startRun',
        blockId: 'prompt',
        agent,
        choice: { login: { kind: 'ark-named', name: profile } },
        startedAt,
        slot: 0,
        id: runId,
      },
    ],
  })
  store.save(board)
  const snapshot = store.snapshot(board.id)
  const runner = new Runner(transport, readFileSync('src/runner/preamble.md', 'utf8'), () => {})
  await runner.start({ ...snapshot, runId })
  const [result] = runner.recover(snapshot.directory, board)
  if (result?.type === 'failed') throw new Error(result.error)
  if (result?.type !== 'done') throw new Error('No answer')
  // Exercise the same document translation as the canvas. Geometry is synthetic.
  const position = (result.blocks ?? [result]).map((_, y) => ({ x: 0, y }))
  const blocks = apply(board, { type: 'finishRun', result, position }).board.blocks.slice(1)
  const words = blocks.map(({ title, text }) => [title, text].join(' ').match(/\S+/g)?.length ?? 0)
  const files = blocks.flatMap((block) => block.files)
  const visual = files.some(
    (file) =>
      (file.mediaType === 'text/html' || file.mediaType.startsWith('image/')) &&
      statSync(store.assetPath(board.id, file.path)).size > 0,
  )
  const valid =
    !result.warning &&
    (kind === 'plain'
      ? words.length === 1 && !!words[0] && words[0] <= 200
      : blocks.length >= 2 && visual)
  const form = result.warning
    ? 'fallback'
    : blocks.length > 1
      ? 'answer.json'
      : files.length
        ? 'text + files'
        : 'text'
  console.log(
    valid ? 'PASS' : 'MISS',
    agent,
    profile,
    kind,
    JSON.stringify({
      form,
      words,
      files: files.map((file) => file.name),
    }),
  )
  if (!valid) process.exitCode = 1
}
