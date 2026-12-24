/** In-memory history for one open board. Publish even intermediate edits for quit safety. */
import type { Board, BoardSettings } from '../board-document'
import { apply, type Command } from '../board-document/commands'
import type { HistoryAction } from '../bridge'

export class BoardHistory {
  private past: Command[] = []
  private future: Command[] = []
  private group?: string

  constructor(
    private board: Board,
    private publish: (next: Board) => void,
  ) {}

  get current() {
    return this.board
  }

  // Launch, progress, cancellation and read receipts must never consume Cmd+Z
  // or invalidate a redo. A successful answer goes through dispatch instead.
  update(command: Command) {
    const { board } = apply(this.board, command)
    if (board === this.board) return
    this.board = board
    this.publish(board)
  }

  /** A drag, edit or scroll sends many commands. Keep only its first inverse. */
  dispatch(command: Command, group?: string) {
    const { board, undo, dissolved } = apply(this.board, command)
    if (board === this.board) return
    if (!group || this.group !== group) this.past.push(undo)
    this.group = group
    this.future = []
    this.board = board
    this.publish(board)
    // A gesture can need feedback even when its consequences are already
    // represented by existing arrows. Keep that feedback out of undo.
    return { dissolved }
  }

  /** Sidebar changes are already durable. Adopt them without replaying a save
   * or adding an entry to the canvas undo stack. */
  syncSettings(settings: BoardSettings) {
    this.board = apply(this.board, { type: 'settings', settings }).board
    return this.board
  }

  finish() {
    this.group = undefined
  }

  /** A drop can finish after Delete or undo has removed its target. */
  hasBlock(id: string) {
    return this.board.blocks.some((block) => block.id === id)
  }

  replay(action: HistoryAction, only?: 'setInstructions') {
    this.finish()
    const [from, to] = action === 'undo' ? [this.past, this.future] : [this.future, this.past]
    // A completed answer can split a typing session while the field stays
    // focused. Never undo it or skip past it to reach an earlier edit.
    if (only && from.at(-1)?.type !== only) return
    const command = from.pop()
    if (!command) return
    const { board, undo } = apply(this.board, command)
    if (board === this.board) return
    to.push(undo)
    this.board = board
    this.publish(board)
  }
}
