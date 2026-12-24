/** Create a reproducible 300-block stress board with the same commands and writer as the app. */
import { resolve } from 'node:path'
import { apply, type Command } from '../src/board-document'
import { BoardStore } from '../src/board-store'

const root = process.argv[2]
if (!root) throw new Error('Usage: npm run fixture:large -- <boards directory>')
const store = new BoardStore(resolve(root), (error) => {
  throw error
})
const board = store.create()
store.rename(board.id, 'Large board')
const commands: Command[] = []

// Twenty independent threads make it easy to check which paths light up after
// panning. Keep all 300 blocks expanded to exercise the full map and culler.
for (let column = 0; column < 20; column++) {
  const ids: string[] = []
  for (let row = 0; row < 15; row++) {
    const id = `b-${column}-${row}`
    const previous = ids.at(-1)
    commands.push({
      type: 'insert',
      block: {
        id,
        author: 'user',
        files: [],
        rev: 0,
        text: `Idea ${column + 1}.${row + 1}\nFollow this thread further.`,
        x: 56 + column * 320,
        y: 64 + row * 160,
        createdAt: new Date(Date.UTC(2026, 0, 1, column, row)).toISOString(),
      },
    })
    if (previous)
      commands.push({ type: 'connect', arrow: { id: `a-${id}`, from: previous, to: id } })
    ids.push(id)
  }
  if (column % 3 === 1) {
    const id = `thread-${column}`
    commands.push(
      { type: 'group', id, blockIds: ids.slice(1, 4) },
      { type: 'setGroup', id, collapsed: false },
    )
  }
}
const result = apply(board, { type: 'batch', commands }).board
store.save(result)
store.flush()
console.log(
  `${result.blocks.length} blocks, ${result.arrows.length} arrows, ${result.groups.length} groups in ${store.directory(board.id)}`,
)
