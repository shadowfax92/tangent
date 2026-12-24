/** Two synthetic answer fans share one follow-up. Every position stays
 * fixed between captures, including when the viewport culls most blocks. */
import { emptyBoard, type Block } from '../src/board-document'
import { note } from './fixtures'

export function denseBoard(zoom: number) {
  const board = emptyBoard('dense', 'Forest survey')
  function add(id: string, text: string, x: number, y: number, parent?: string) {
    const block: Block = {
      ...note,
      id,
      text,
      x,
      y,
      author: id === 'Q' || id === 'M' ? 'user' : 'ai',
      createdAt: new Date(Date.parse(note.createdAt) + board.blocks.length * 1000).toISOString(),
    }
    if (id === 'L0')
      block.files = [{ name: 'counts.csv', path: 'assets/counts.csv', mediaType: 'text/csv' }]
    board.blocks.push(block)
    if (parent) board.arrows.push({ id: parent + id, from: parent, to: id })
  }
  add('Q', 'What shaped this forest?', 2680, 120)
  const topics = [
    'Canopy',
    'Saplings',
    'Fungi',
    'Understory',
    'Birdsong',
    'Soil',
    'Insects',
    'Mosses',
    'Ferns',
  ]
  const rows = ['Transect', 'Measurements', 'Seasonal change', 'Exceptions', 'Open questions']
  for (const head of ['L', 'R']) {
    const offset = head === 'L' ? 0 : 2808
    add(
      head,
      head === 'L'
        ? '# North slope\nShelter and retained moisture support a dense understory.'
        : '# South slope\nExposed ridges dry earlier in the growing season.',
      offset + 1248,
      620,
      'Q',
    )
    for (const [i, topic] of topics.entries()) {
      const id = head + i
      add(id, topic, offset + i * 312, 1000, head)
      for (const [j, row] of rows.entries())
        add(`${id}.${j}`, `${topic} · ${row}`, offset + i * 312, 1440 + j * 400, id)
    }
  }
  add('M', 'Compare the canopy transects', 2680, 3640, 'L0.0')
  board.arrows.push({ id: 'right', from: 'R0.0', to: 'M' })
  board.view =
    zoom < 0.6
      ? { zoom, x: 612 - 2784 * zoom, y: 423 - 1880 * zoom }
      : { zoom, x: 612 - 1380 * zoom, y: 245 - 620 * zoom }
  return board
}
