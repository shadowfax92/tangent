/** Board document history and the board store's two import sources, without Electron. */
import { createHash } from 'node:crypto'
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { apply, serialize } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'
import { example, note } from '../fixtures'

let root: string
let store: BoardStore
let folder: string
let assets: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tangent-files-'))
  store = new BoardStore(root, (error) => {
    throw error
  })
  folder = store.create().id
  assets = join(root, folder, 'assets')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

test('concurrent disk and clipboard imports store one hashed file and preserve each display name', async () => {
  const bytes = Buffer.from('# My idea\n')
  const source = join(root, 'Notes.md')
  writeFileSync(source, bytes)
  const [file, copy] = await Promise.all([
    store.importFile(folder, source),
    store.importFile(folder, { name: 'Other.md', mediaType: '', bytes }),
  ])
  const digest = createHash('sha256').update(bytes).digest('hex')
  expect(file).toEqual({
    name: 'Notes.md',
    mediaType: 'text/markdown',
    path: `assets/${digest}.md`,
  })
  expect(copy).toEqual({ ...file, name: 'Other.md' })
  expect(readdirSync(assets)).toEqual([`${digest}.md`])
  writeFileSync(source, 'Changed')
  expect(readFileSync(store.assetPath(folder, `assets/${digest}.md`))).toEqual(bytes)
  const alias = await store.importFile(folder, { name: 'Copy.txt', bytes, mediaType: '' })
  expect(alias?.path).toBe(`assets/${digest}.txt`)
  expect(statSync(join(assets, `${digest}.txt`)).ino).toBe(
    statSync(join(assets, `${digest}.md`)).ino,
  )
})

test('canvas imports only images, while blocks accept arbitrary bytes and unknown extensions', async () => {
  const bytes = Uint8Array.from([1, 2, 0])
  const source = { name: 'data.unknown-file', bytes, mediaType: '' }
  expect(await store.importFile(folder, source, true)).toBeUndefined()
  expect(readdirSync(assets)).toEqual([])
  expect(await store.importFile(folder, source)).toMatchObject({
    mediaType: 'application/octet-stream',
  })
  expect(await store.importFile(folder, { ...source, name: 'Image.PNG' }, true)).toMatchObject({
    mediaType: 'image/png',
    path: expect.stringMatching(/\.PNG$/),
  })
  expect(
    await store.importFile(folder, { ...source, name: 'clip', mediaType: 'image/jpeg' }, true),
  ).toMatchObject({ mediaType: 'image/jpeg' })
})

test('asset access stays inside the open board and refuses file and directory links', async () => {
  const file = join(root, 'elsewhere')
  writeFileSync(file, 'outside')
  symlinkSync(file, join(assets, 'link'))
  for (const name of [
    '/etc/hosts',
    'board.json',
    'assets/../board.json',
    'assets/link',
    'assets/..',
  ]) {
    expect(() => store.assetPath(folder, name)).toThrow()
  }
  rmSync(assets, { recursive: true })
  symlinkSync(root, assets)
  expect(() => store.assetPath(folder, 'assets/elsewhere')).toThrow()
  await expect(store.importFile(folder, file)).rejects.toThrow()
  store.create()
  expect(() => store.importFile(folder, file)).toThrow(/not open/)
  expect(() => store.assetPath(folder, 'assets/elsewhere')).toThrow(/not open/)
})

test('attach and detach undo by slot, advance revisions and leave the bytes available', async () => {
  const file = await store.importFile(folder, {
    name: 'One.md',
    bytes: Buffer.from('hi'),
    mediaType: '',
  })
  if (!file) throw new Error('Missing import')
  const id = note.id
  const one = apply(example, { type: 'attach', id, file })
  const alias = { ...file, name: 'Two.md' }
  const two = apply(one.board, { type: 'attach', id, file: alias })
  const removed = apply(two.board, { type: 'detach', id, index: 0 })
  expect(removed.board.blocks[0]).toEqual({ ...note, files: [alias], rev: 4 })
  const restored = apply(removed.board, removed.undo)
  expect(restored.board.blocks[0]).toEqual({ ...note, files: [file, alias], rev: 5 })
  const empty = apply(apply(restored.board, two.undo).board, one.undo)
  expect(empty.board.blocks[0]).toEqual({ ...note, rev: 7 })
  expect(readFileSync(store.assetPath(folder, file.path), 'utf8')).toBe('hi')
  expect(() => apply(empty.board, { type: 'detach', id, index: 0 })).toThrow()
})

test('resize is reversible layout, including restoring the default width', () => {
  const id = note.id
  const resized = apply(example, { type: 'resize', id, width: 420 })
  expect(resized.board.blocks[0]).toEqual({ ...note, width: 420 })
  expect(serialize(apply(resized.board, resized.undo).board)).toBe(serialize(example))
  for (const width of [-1, 0, Infinity, NaN]) {
    expect(() => apply(example, { type: 'resize', id, width })).toThrow(/width/)
  }
})
