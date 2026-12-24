/** Opt-in, fresh board runs through the production runner. Only the shape,
 * word counts and synthetic attachment names leave the temporary board. */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent } from '../src/agents'
import { apply } from '../src/board-document'
import type { BoardStore } from '../src/board-store'
import { Runner } from '../src/runner'
import type { Transport } from '../src/runner/transport'

export const probes = {
  plain: 'What is a bookmark in a book?',
  compare: 'Compare three ways to arrange six squares on a page and show them in an image.',
  breakdown: 'Compare three ways to arrange six squares on a page. Break it down.',
}
export type Probe = keyof typeof probes

export async function checkAnswer(
  agent: Agent,
  profile: string,
  kind: Probe,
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
  const image = files.some(
    (file) =>
      file.mediaType.startsWith('image/') &&
      statSync(store.assetPath(board.id, file.path)).size > 0,
  )
  // The runner also returns a block for plain text with attachments. Check
  // the temporary output to catch a manifest that produced only one card.
  const manifest = existsSync(join(snapshot.directory, 'runs', runId, 'out', 'answer.json'))
  const single = !manifest && words.length === 1 && !!words[0] && words[0] <= 400
  const valid =
    !result.warning &&
    (kind === 'breakdown' ? blocks.length >= 2 : single && (kind === 'plain' || image))
  const form = result.warning
    ? 'fallback'
    : manifest
      ? 'answer.json'
      : files.length
        ? 'text + files'
        : 'text'
  return { valid, form, words, files: files.map((file) => file.name) }
}
