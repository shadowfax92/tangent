/** The board store owns the boards root, the active save target and all board.json writes. */
import { randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import {
  apply,
  type Board,
  type BoardSettings,
  emptyBoard,
  parse,
  serialize,
} from '../board-document'
import { assetPath, importAsset, type ImportSource } from './assets'

export type { ImportSource }

// A folder is the stable key, even for restored copies with the same document id.
export type BoardSummary = BoardSettings & { folder: string; count: number }
export type BoardEntry = BoardSummary | { folder: string; error: string }

export class BoardStore {
  private opened?: BoardSettings & { id: string; folder: string }
  private pending?: Board
  private timer?: ReturnType<typeof setTimeout>
  private trashing?: string

  constructor(
    private readonly root: string,
    private readonly report: (error: unknown) => void,
    private readonly profile?: string,
  ) {}

  get currentFolder() {
    return this.opened?.folder
  }

  private activeDirectory(folder: string) {
    if (folder !== this.currentFolder || folder === this.trashing)
      throw new Error('This board is not open.')
    return this.directory(folder)
  }

  importFile(folder: string, source: ImportSource, imagesOnly = false) {
    return importAsset(this.activeDirectory(folder), source, imagesOnly)
  }

  assetPath(folder: string, path: string) {
    return assetPath(this.activeDirectory(folder), path)
  }

  list(): BoardEntry[] {
    mkdirSync(this.root, { recursive: true })
    const rows: { edited: number; entry: BoardEntry }[] = []
    for (const dir of readdirSync(this.root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue
      const folder = dir.name
      let edited = 0
      try {
        // Non-board directories (including an isolated .app-data) have no document.
        const file = lstatSync(join(this.root, folder, 'board.json'), { throwIfNoEntry: false })
        if (!file) continue
        edited = file.mtimeMs
        if (!file.isFile()) throw new Error('Expected a regular board.json file.')
        const board = parse(readFileSync(join(this.root, folder, 'board.json'), 'utf8'))
        rows.push({ edited, entry: summary(folder, board) })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        rows.push({ edited, entry: { folder, error: message } })
      }
    }
    return rows.sort((a, b) => b.edited - a.edited).map(({ entry }) => entry)
  }

  /** Opening an older board must not make it look newly edited. */
  preferred(entries: BoardEntry[]) {
    const last = this.lastFolder()
    const available = entries.filter((entry) => !('error' in entry))
    return (available.find((entry) => entry.folder === last) ?? available[0])?.folder
  }

  load(folder?: string): Board {
    this.flush()
    if (folder === undefined) {
      const entries = this.list()
      if (!entries.length) return this.create()
      folder = this.preferred(entries)
      if (folder === undefined) {
        this.opened = undefined
        const first = entries[0]
        throw new Error(first && 'error' in first ? first.error : 'No readable boards.')
      }
    }
    // A failed switch must leave the previous canvas with a valid save target.
    return this.activate(folder, this.read(folder))
  }

  create(): Board {
    this.flush()
    mkdirSync(this.root, { recursive: true })
    const board = emptyBoard(randomUUID())
    const directory = join(this.root, board.id)
    mkdirSync(directory)
    mkdirSync(join(directory, 'assets'))
    mkdirSync(join(directory, 'runs'))
    writeAtomic(join(directory, 'board.json'), serialize(board))
    return this.activate(board.id, board)
  }

  rename(folder: string, title: string) {
    if (!title.trim()) throw new Error('Enter a board name.')
    return this.changeSettings(folder, { title: title.trim() })
  }

  setWorkdir(folder: string, workdir: string | null) {
    return this.changeSettings(folder, { workdir })
  }

  /** Only main can turn a sidebar key into a path for Finder or Trash. */
  directory(folder: string) {
    if (!folder || folder === '.' || folder === '..' || basename(folder) !== folder) {
      throw new Error('Invalid board folder.')
    }
    const directory = join(this.root, folder)
    if (!lstatSync(directory).isDirectory() || !lstatSync(join(directory, 'board.json')).isFile()) {
      throw new Error('Expected a board folder and a regular board.json file.')
    }
    return directory
  }

  async trash(folder: string, move: (directory: string) => Promise<void>) {
    if (this.trashing) throw new Error('Already moving a board to the Trash.')
    this.flush()
    this.read(folder)
    // Await the OS before giving up the current board. A failed move keeps it editable.
    this.trashing = folder
    try {
      await move(this.directory(folder))
      if (this.currentFolder === folder) this.opened = undefined
    } finally {
      this.trashing = undefined
    }
  }

  save(board: Board, folder = this.currentFolder) {
    const open = this.opened
    if (!open || open.folder !== folder || open.id !== board.id || folder === this.trashing) {
      throw new Error('This board is not open.')
    }
    // The sidebar owns settings through separate calls. An in-flight canvas snapshot
    // can still have the old title or workdir when the next keystroke arrives.
    this.pending = apply(board, { type: 'settings', settings: open }).board
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      try {
        this.flush()
      } catch (error) {
        this.report(error)
      }
    }, 250)
  }

  /** The runner reads only an open, committed snapshot. Flush the launch
   * record before any agent work so a crash always leaves a recovery key. */
  snapshot(folder: string) {
    if (folder !== this.currentFolder) throw new Error('This board is not open.')
    this.flush()
    const board = this.read(folder)
    if (this.opened?.id !== board.id) throw new Error('The board was replaced.')
    return { board, directory: this.directory(folder) }
  }

  /** Flush synchronously so shutdown cannot race an earlier rename. Keep pending data on failure. */
  flush() {
    clearTimeout(this.timer)
    if (!this.pending || !this.opened) return
    const { folder, id } = this.opened
    // The owner can replace or restore a folder in Finder during a debounce.
    // A broken or unrelated replacement must never receive the pending snapshot.
    const file = join(this.directory(folder), 'board.json')
    if (parse(readFileSync(file, 'utf8')).id !== id) throw new Error('The board was replaced.')
    writeAtomic(file, serialize(this.pending))
    this.pending = undefined
  }

  private read(folder: string) {
    if (this.trashing === folder) throw new Error('Moving this board to the Trash.')
    return parse(readFileSync(join(this.directory(folder), 'board.json'), 'utf8'))
  }

  private changeSettings(folder: string, settings: Partial<BoardSettings>) {
    this.flush()
    const previous = this.read(folder)
    if (this.opened?.folder === folder && this.opened.id !== previous.id) {
      throw new Error('The board was replaced.')
    }
    const { board } = apply(previous, { type: 'settings', settings })
    if (previous !== board)
      writeAtomic(join(this.directory(folder), 'board.json'), serialize(board))
    if (this.currentFolder === folder) this.opened = { ...summary(folder, board), id: board.id }
    return summary(folder, board)
  }

  private activate(folder: string, board: Board) {
    if (this.profile) {
      mkdirSync(this.profile, { recursive: true })
      writeAtomic(join(this.profile, 'last-board.json'), JSON.stringify(folder))
    }
    this.opened = { ...summary(folder, board), id: board.id }
    return board
  }

  private lastFolder(): string | undefined {
    if (!this.profile) return
    try {
      return JSON.parse(readFileSync(join(this.profile, 'last-board.json'), 'utf8'))
    } catch {
      // Missing or invalid preferences fall back to the most recently edited readable board.
      return undefined
    }
  }
}

function summary(folder: string, board: Board): BoardSummary {
  return { folder, title: board.title, workdir: board.workdir, count: board.blocks.length }
}

function writeAtomic(file: string, json: string) {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, json, { flag: 'wx' })
    renameSync(temporary, file)
  } finally {
    rmSync(temporary, { force: true })
  }
}
