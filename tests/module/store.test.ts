import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { apply, parse } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'
import { example, note } from '../fixtures'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tangent-store-'))
  vi.stubEnv('TANGENT_HOME', root)
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

test('creates one board, debounces edits and atomically replaces the file', () => {
  const store = new BoardStore(root, (error) => {
    throw error
  })
  const board = store.load()
  const dir = join(root, board.id)
  const file = join(dir, 'board.json')
  const inode = statSync(file).ino
  expect(readdirSync(root)).toEqual([board.id])
  expect(existsSync(join(dir, 'assets'))).toBe(true)
  const first = apply(board, { type: 'insert', block: note }).board
  store.save(first)
  vi.advanceTimersByTime(200)
  const next = apply(first, { type: 'edit', id: note.id, text: 'new' }).board
  store.save(next)
  vi.advanceTimersByTime(100)
  expect(parse(readFileSync(file, 'utf8'))).toEqual(board)
  vi.advanceTimersByTime(200)
  expect(statSync(file).ino).not.toBe(inode)
  expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
  expect(store.load()).toEqual(next)
})

test('flush commits the last pending snapshot immediately, without another timer', () => {
  const store = new BoardStore(root, vi.fn())
  const next = apply(store.load(), { type: 'insert', block: note }).board
  store.save(next)
  store.flush()
  expect(vi.getTimerCount()).toBe(0)
  expect(new BoardStore(root, vi.fn()).load()).toEqual(next)
})

test('a failed load disables saving and preserves the broken file', () => {
  const store = new BoardStore(root, vi.fn())
  const board = store.load()
  const file = join(root, board.id, 'board.json')
  writeFileSync(file, '{')
  expect(() => store.load()).toThrow(/board.json/)
  expect(() => store.save(board)).toThrow(/not open/)
  store.flush()
  expect(readFileSync(file, 'utf8')).toBe('{')
})

test('refuses another board and reports a failed write without replacing good data', () => {
  const report = vi.fn()
  const store = new BoardStore(root, report)
  const board = store.load()
  expect(() => store.save({ ...board, id: 'other' })).toThrow(/not open/)
  store.save({ ...board, view: { x: 0, y: 0, zoom: 0 } })
  vi.runAllTimers()
  expect(report).toHaveBeenCalledOnce()
  expect(new BoardStore(root, vi.fn()).load()).toEqual(board)
})

test('lists by document edit time, reopens the last folder and falls back if it disappears', () => {
  const profile = join(root, '.app-data')
  const start = () => new BoardStore(root, vi.fn(), profile)
  const store = start()
  const first = store.load()
  const second = store.create()
  expect(first.id).not.toBe(second.id)
  expect(second).toMatchObject({ title: 'Untitled', blocks: [], workdir: null })
  utimesSync(join(root, first.id, 'board.json'), 1, 1)
  expect(store.list().map((item) => item.folder)).toEqual([second.id, first.id])
  expect(store.load(first.id)).toEqual(first)
  expect(start().load()).toEqual(first)
  expect(statSync(join(root, first.id, 'board.json')).mtimeMs).toBe(1000)
  rmSync(join(root, first.id), { recursive: true })
  expect(start().load()).toEqual(second)
})

test('keeps folder identity and the whole document when changing title or working directory', () => {
  const folder = 'restored'
  mkdirSync(join(root, folder))
  const file = join(root, folder, 'board.json')
  writeFileSync(file, JSON.stringify(example))
  const store = new BoardStore(root, vi.fn())
  const original = store.load()
  expect(store.currentFolder).toBe(folder)
  const title = '../unrelated/folder'
  store.rename(folder, title)
  expect(parse(readFileSync(file, 'utf8'))).toEqual({ ...original, title })
  expect(readdirSync(root)).toEqual([folder])
  const editing = apply(original, { type: 'edit', id: note.id, text: 'Still editing' }).board
  const updated = apply(editing, { type: 'setInstructions', text: 'Keep this edit' }).board
  store.save(updated)
  store.setWorkdir(folder, null)
  expect(store.load(folder)).toEqual({ ...updated, title, workdir: null })
  const other = store.create()
  store.setWorkdir(folder, root)
  expect(store.currentFolder).toBe(other.id)
  expect(store.load(folder)).toEqual({ ...updated, title, workdir: root })
})

test('flushes before switching, rejects late saves even from a copy, and retains failed writes', () => {
  const store = new BoardStore(root, vi.fn())
  const first = store.load()
  const copy = join(root, 'copy')
  mkdirSync(copy)
  writeFileSync(join(copy, 'board.json'), JSON.stringify(first))
  const inserted = apply(first, { type: 'insert', block: note }).board
  const edited = apply(inserted, {
    type: 'setInstructions',
    text: 'Only in the first folder',
  }).board
  store.save(edited, first.id)
  expect(store.load('copy')).toEqual(first)
  expect(vi.getTimerCount()).toBe(0)
  expect(JSON.stringify(store.list())).not.toContain('Only in the first folder')
  expect(() => store.save(edited, first.id)).toThrow(/not open/)
  expect(store.load(first.id)).toEqual(edited)
  store.save({ ...edited, view: { x: 0, y: 1, zoom: 0 } })
  expect(() => store.load('copy')).toThrow(/zoom/)
  expect(store.currentFolder).toBe(first.id)
  store.save(edited)
  expect(store.load('copy')).toEqual(first)
})

test('isolates broken folders and refuses traversal or links across the root', async () => {
  const store = new BoardStore(root, vi.fn())
  const board = store.create()
  const broken = join(root, 'broken')
  mkdirSync(broken)
  const file = join(broken, 'board.json')
  writeFileSync(file, '{')
  symlinkSync(join(root, board.id), join(root, 'linked'))
  expect(store.list()).toContainEqual({ folder: 'broken', error: expect.stringMatching(/JSON/) })
  expect(store.load()).toEqual(board)
  for (const folder of ['broken', '..', '.', 'linked', '../alias', `${board.id}/..`]) {
    expect(() => store.load(folder)).toThrow()
    expect(() => store.rename(folder, 'oops')).toThrow()
    expect(() => store.setWorkdir(folder, root)).toThrow()
    const move = vi.fn()
    await expect(store.trash(folder, move)).rejects.toThrow()
    expect(move).not.toHaveBeenCalled()
  }
  expect(readFileSync(file, 'utf8')).toBe('{')
  expect(store.load()).toEqual(board)
})

test('Trash receives the entire flushed folder, supports failure and lets Finder restore it', async () => {
  const boards = join(root, 'boards')
  const store = new BoardStore(boards, vi.fn())
  const first = store.load()
  await expect(
    store.trash(first.id, async () => {
      throw new Error('OS denied')
    }),
  ).rejects.toThrow('OS denied')
  const next = apply(first, { type: 'insert', block: note }).board
  store.save(next)
  const trash = join(root, 'trash')
  await store.trash(first.id, async (directory) => {
    expect(directory).toBe(join(boards, first.id))
    expect(() => store.save(first)).toThrow(/not open/)
    renameSync(directory, trash)
  })
  expect(store.list()).toEqual([])
  expect(() => store.save(first)).toThrow(/not open/)
  expect(store.load().id).not.toBe(first.id)
  renameSync(trash, join(boards, first.id))
  expect(store.load(first.id)).toEqual(next)
  expect(existsSync(join(boards, first.id, 'assets'))).toBe(true)
})

test('a document that becomes unreadable while a save is pending survives a switch attempt', () => {
  const store = new BoardStore(root, vi.fn())
  const first = store.load()
  const second = store.create()
  const file = join(root, second.id, 'board.json')
  const next = apply(second, { type: 'insert', block: note }).board
  store.save(next)
  writeFileSync(file, '{')
  expect(() => store.load(first.id)).toThrow(/board.json/)
  expect(readFileSync(file, 'utf8')).toBe('{')
  expect(store.currentFolder).toBe(second.id)
  writeFileSync(file, JSON.stringify(second))
  expect(store.load(first.id)).toEqual(first)
  expect(store.load(second.id)).toEqual(next)
})
