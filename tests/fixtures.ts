/** A complete version 1 board from later in the lifecycle, including optional fields. */
import type { Block, Board } from '../src/board-document'

export const note: Block = {
  id: 'question',
  author: 'user',
  files: [],
  rev: 1,
  createdAt: '2026-12-22T09:00:00Z',
  text: 'Where do these two disagree?',
  x: 5,
  y: -25,
}

export const tallPrompt = {
  ...note,
  text: Array.from({ length: 10 }, (_, i) => `Line ${i + 1}`).join('\n'),
  x: 280,
  y: 100,
}

export const example: Board = {
  version: 1,
  id: 'one',
  title: 'What is life?',
  workdir: '/example',
  view: { x: 50, y: -10, zoom: 1.4 },
  blocks: [
    note,
    {
      id: 'answer',
      author: 'ai',
      title: 'Comparing definitions',
      text: 'Here are the differences.',
      files: [{ name: 'table.md', path: 'assets/abc.md', mediaType: 'text/markdown' }],
      x: 5,
      y: 100,
      width: 330,
      rev: 3,
      createdAt: '2026-12-22T09:01:00Z',
      runId: 'compare',
      unread: true,
    },
  ],
  arrows: [{ id: 'a', from: 'question', to: 'answer' }],
  groups: [{ id: 'one', title: 'Discussion', blockIds: ['question', 'answer'], collapsed: true }],
  runs: [
    {
      id: 'compare',
      blockId: 'question',
      agent: 'claude',
      profile: 'test',
      cwd: '/example',
      slot: 0,
      start: 'continued',
      startReason: 'matching path',
      parentRunId: 'prior',
      inputs: [{ blockId: 'question', rev: 1 }],
      outputs: [{ blockId: 'answer', rev: 1 }],
      status: 'done',
      sessionId: 'save',
      startedAt: '2026-12-22T09:00:02Z',
      endedAt: '2026-12-22T09:01:00Z',
      error: '',
    },
  ],
}

export const invalidBoards = [
  { name: 'version', value: { ...example, version: 2 }, message: /unsupported board version 2/i },
  {
    name: 'dangling endpoint',
    value: { ...example, arrows: [{ id: 'b', from: 'question', to: 'gone' }] },
    message: /missing block.*gone/i,
  },
  {
    name: 'cycle',
    value: { ...example, arrows: [...example.arrows, { id: 'b', from: 'answer', to: 'question' }] },
    message: /loop of arrows/i,
  },
]
