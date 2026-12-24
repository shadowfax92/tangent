/** Land synthetic answers through document commands so the fixtures exercise the
 * same run provenance, generated links and undo records as a recovered turn. */
import { apply, emptyBoard, type AnswerBlock, type Board } from '../src/board-document'
import { note } from './fixtures'

export const source = 'answer-trip'
export const next = { ...note, id: 'next', text: 'Where should we start?', x: 530, y: 285 }
export const target = {
  agent: 'codex' as const,
  choice: { login: { kind: 'native' as const } },
  profile: '',
  cwd: '/synthetic',
}

export function answer(board: Board, blockId: string, id: string, blocks: AnswerBlock[]) {
  const started = apply(board, {
    type: 'startRun',
    id,
    blockId,
    startedAt: note.createdAt,
    slot: 0,
    agent: target.agent,
    choice: target.choice,
    directory: target.cwd,
  })
  return apply(started.board, {
    type: 'finishRun',
    result: {
      type: 'done',
      runId: id,
      endedAt: '2026-12-22T09:01:00Z',
      sessionId: `save-${id}`,
      origin: { start: 'fresh', startReason: 'first run' },
      text: '',
      blocks,
      choice: target.choice,
      profile: target.profile,
      cwd: target.cwd,
      models: { session: { id: 'fixture-one', source: 'config' } },
    },
    position: blocks.map((_, i) => ({ x: i ? 135 : 95, y: 175 + i * 125 })),
  }).board
}

export function trip(
  parts: AnswerBlock[] = [
    { text: 'Two routes', files: [] },
    { text: 'Ridge', parent: 0, files: [] },
    { text: 'Summit', parent: 1, files: [] },
    { text: 'Valley', parent: 0, files: [] },
  ],
) {
  const board = {
    ...emptyBoard('synthetic', 'Walking routes'),
    blocks: [{ ...note, text: 'Compare two walks', x: 95, y: 65 }, next],
  }
  return answer(board, note.id, 'trip', parts)
}

export const dozen = Array.from(
  { length: 12 },
  (_, i): AnswerBlock => ({
    text: i ? `Stage ${i}` : 'Itinerary',
    ...(i && { parent: i === 2 ? 1 : 0 }),
    files: i === 2 ? [{ name: 'map.txt', path: 'assets/map.txt', mediaType: 'text/plain' }] : [],
  }),
)
