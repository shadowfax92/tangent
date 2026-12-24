/** Three branches, two merges, an isolated file and four external notes.
 * The expected transcript is in causal order, independent of board storage. */
import { emptyBoard, type Block, type Board } from '../src/board-document'
import { note } from './fixtures'

export const members = Array.from({ length: 20 }, (_, i) => `m${String(i + 1).padStart(2, '0')}`)
export const expectedIds = ['root', ...members, 'T']
const files: Record<string, string[]> = {
  m03: ['table.md'],
  m09: ['a.txt', 'b.txt'],
  m20: ['sketch.png'],
}
const prompt = 'summarise these as points here concisely'
const answers = new Set([
  'm02',
  'm03',
  'm04',
  'm06',
  'm08',
  'm09',
  'm11',
  'm13',
  'm15',
  'm16',
  'm18',
])

export function transcript(prefix = '') {
  return expectedIds.map((key, i) => ({
    id: i + 1,
    type: answers.has(key) ? 'ai' : 'user',
    message: key === 'T' ? prompt : key === 'm01' ? 'Categories?\nMARK-m01' : `MARK-${key}`,
    ...(files[key] && {
      references: { attachments: files[key].map((name) => `${prefix}assets/${name}`) },
    }),
  }))
}

export function groupBoard(connected = true): Board {
  const pairs = [
    'root m01',
    'root side',
    'm01 m02',
    'm01 m03',
    'm01 m04',
    'm02 m05',
    'm05 m06',
    'm03 m07',
    'm07 m08',
    'm07 m09',
    'm06 m10',
    'm08 m10',
    'm10 m11',
    'm04 m12',
    'm12 m13',
    'm11 m14',
    'm13 m14',
    'm14 m15',
    'm14 m16',
    'm15 m17',
    'm17 m18',
    'm16 m19',
    'm18 down',
  ]
  const blocks = [...expectedIds, 'side', 'down', 'lone'].map(
    (id, i): Block => ({
      ...note,
      id,
      author: answers.has(id) ? 'ai' : 'user',
      rev: i + 1,
      createdAt: new Date(Date.parse(note.createdAt) + i * 1000).toISOString(),
      x: id === 'root' ? 0 : id === 'T' ? 420 : 420 + ((i - 1) % 4) * 420,
      y: id === 'T' ? 400 : 100 + Math.floor((i - 1) / 4) * 540,
      title: id === 'm01' ? 'Categories?' : undefined,
      text: id === 'T' ? prompt : `MARK-${id}`,
      files: (files[id] ?? []).map((name) => ({
        name,
        path: `assets/${name}`,
        mediaType: 'text/plain',
      })),
    }),
  )
  return {
    ...emptyBoard('group-context'),
    blocks: blocks.reverse(),
    arrows: pairs.map((pair, i) => {
      const [from = '', to = ''] = pair.split(' ')
      return { id: `a${i}`, from, to }
    }),
    groups: [
      {
        id: 'G',
        title: 'What are categories?',
        blockIds: [...members].reverse(),
        collapsed: true,
        ...(connected && { arrows: [{ id: 'feed', to: 'T' }] }),
      },
    ],
  }
}
