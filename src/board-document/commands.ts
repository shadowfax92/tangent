/** Board document commands are the sole mutation boundary, shared by edits, undo and redo. */
import { canEditInstructions, effectiveInstructions } from './instructions'
import { changeRun, type RunCommand } from './runs'
import type { Arrow, Block, Board, FileRef, Group, GroupArrow } from './format'
import { branchOwners, checkGraph } from './graph'
import { applyGroup, checkGroups, type GroupCommand } from './groups'

export type BoardSettings = Pick<Board, 'title' | 'workdir'>

export type Command =
  | { type: 'setInstructions'; text: string }
  | GroupCommand
  | RunCommand
  | { type: 'setFolded'; id: string; folded: boolean }
  | { type: 'unread'; id: string; value: boolean }
  | { type: 'batch'; commands: Command[] }
  | { type: 'connect'; arrow: Arrow; index?: number }
  | { type: 'setParts'; id: string; parts: boolean }
  | { type: 'connectGroup'; group: string; arrow: GroupArrow; index?: number }
  | { type: 'disconnect'; id: string }
  | { type: 'settings'; settings: Partial<BoardSettings> }
  | { type: 'insert'; block: Block; restore?: Pick<Board, 'arrows' | 'groups'> & { index: number } }
  | { type: 'remove'; id: string }
  | { type: 'edit'; id: string; title?: string; text: string }
  | { type: 'attach'; id: string; file: FileRef; index?: number }
  | { type: 'detach'; id: string; index: number }
  | { type: 'resize'; id: string; width?: number }
  | { type: 'move'; id: string; x: number; y: number }
  | { type: 'view'; view: Board['view'] }

// An empty list is invalid on disk. Both disconnect and target removal
// restore the legacy v1 shape when the final arrow disappears.
function withArrows(group: Group, arrows: GroupArrow[]) {
  return { ...group, arrows: arrows.length ? arrows : undefined }
}

type Change = {
  board: Board
  undo: Command
  /** A direct regroup gesture left a link on its original path. Never persisted or replayed. */
  dissolved?: boolean
}

/** A fold belongs to ordinary children only. Restore edges before replaying
 * the choice, since setFolded deliberately ignores a leaf. Each batch step
 * owns its own inverse, including removals during undo of a multipart answer. */
export function apply(board: Board, command: Command): Change {
  const change = applyStep(board, command)
  if (change.board.arrows === board.arrows || command.type === 'batch') return change
  const parents = branchOwners(change.board)
  const restore: Command[] = []
  const blocks = change.board.blocks.map((block) => {
    if (!block.folded || parents.has(block.id)) return block
    restore.push({ type: 'setFolded', id: block.id, folded: true })
    const updated = { ...block }
    delete updated.folded
    return updated
  })
  if (!restore.length) return change
  return {
    ...change,
    board: { ...change.board, blocks },
    undo: { type: 'batch', commands: [change.undo, ...restore] },
  }
}

function applyStep(board: Board, command: Command): Change {
  switch (command.type) {
    case 'startRun':
    case 'finishRun':
    case 'dismissRun':
    case 'setRun':
      return changeRun(board, command)
    case 'group':
    case 'setGroup':
    case 'ungroup':
    case 'restoreGroups':
      return applyGroup(board, command)
  }
  if (command.type === 'batch') {
    // A gesture publishes once, even when it creates both endpoints and arrows.
    // Reverse the steps so undo never refers to a block that has already gone.
    const inverses: Command[] = []
    for (const step of command.commands) {
      const result = apply(board, step)
      if (result.board !== board) inverses.push(result.undo)
      board = result.board
    }
    return { board, undo: { type: 'batch', commands: inverses.reverse() } }
  }

  if (command.type === 'connect') {
    const arrows = board.arrows.slice()
    arrows.splice(command.index ?? arrows.length, 0, command.arrow)
    const updated = { ...board, arrows }
    checkGraph(updated)
    return { board: updated, undo: { type: 'disconnect', id: command.arrow.id } }
  }

  if (command.type === 'setParts') {
    const index = board.arrows.findIndex((arrow) => arrow.id === command.id)
    const arrow = board.arrows[index]
    if (!arrow) throw new Error(`Missing arrow ${command.id}.`)
    if (!!arrow.parts === command.parts) return { board, undo: command }
    const { parts, ...plain } = arrow
    // Preserve the arrow ID and slot, including on undo. An explicit switch
    // must either change the mode as requested or leave history untouched.
    const replacement: Arrow = command.parts ? { ...plain, parts: true } : plain
    const updated = { ...board, arrows: board.arrows.toSpliced(index, 1, replacement) }
    checkGraph(updated)
    return { board: updated, undo: { ...command, parts: !!parts } }
  }

  if (command.type === 'connectGroup') {
    const group = board.groups.find((g) => g.id === command.group)
    if (!group) throw new Error(`Missing group ${command.group}.`)
    const arrows = group.arrows?.slice() ?? []
    arrows.splice(command.index ?? arrows.length, 0, command.arrow)
    const groups = board.groups.map((g) => (g === group ? { ...g, arrows } : g))
    const updated = { ...board, groups }
    checkGraph(updated)
    return { board: updated, undo: { type: 'disconnect', id: command.arrow.id } }
  }

  if (command.type === 'disconnect') {
    const index = board.arrows.findIndex((arrow) => arrow.id === command.id)
    const arrow = board.arrows[index]
    if (!arrow) {
      for (const group of board.groups) {
        if (!group.arrows) continue
        const slot = group.arrows.findIndex((a) => a.id === command.id)
        const link = group.arrows[slot]
        if (!link) continue
        const arrows = group.arrows.toSpliced(slot, 1)
        const groups = board.groups.map((g) => (g === group ? withArrows(g, arrows) : g))
        return {
          board: { ...board, groups },
          undo: { type: 'connectGroup', group: group.id, arrow: link, index: slot },
        }
      }
      throw new Error(`Missing arrow ${command.id}.`)
    }
    const arrows = board.arrows.slice()
    arrows.splice(index, 1)
    return { board: { ...board, arrows }, undo: { type: 'connect', arrow, index } }
  }

  if (command.type === 'setInstructions') {
    const previous = board.instructions ?? ''
    if (command.text === previous || !canEditInstructions(board)) return { board, undo: command }
    // Undo restores only the words. Rewinding the counter could make an old
    // provider save look compatible after undo followed by a different edit.
    const next = { ...board }
    if (command.text) next.instructions = command.text
    else delete next.instructions
    if (effectiveInstructions(previous) !== effectiveInstructions(command.text))
      next.instructionsRev = (board.instructionsRev ?? 0) + 1
    return { board: next, undo: { type: 'setInstructions', text: previous } }
  }

  if (command.type === 'settings') {
    const { title = board.title, workdir = board.workdir } = command.settings
    if (title === board.title && workdir === board.workdir) return { board, undo: command }
    return {
      board: { ...board, title, workdir },
      undo: { type: 'settings', settings: { title: board.title, workdir: board.workdir } },
    }
  }

  if (command.type === 'view') {
    const { x, y, zoom } = command.view
    if (![x, y, zoom].every(Number.isFinite) || zoom <= 0) throw new Error('Invalid view.')
    if (x === board.view.x && y === board.view.y && zoom === board.view.zoom)
      return { board, undo: command }
    return { board: { ...board, view: command.view }, undo: { type: 'view', view: board.view } }
  }

  const blocks = board.blocks.slice()
  if (command.type === 'insert') {
    const { block, restore } = command
    if (blocks.some((b) => b.id === block.id)) throw new Error(`Duplicate block ${block.id}.`)
    blocks.splice(restore?.index ?? blocks.length, 0, block)
    const updated = {
      ...board,
      blocks,
      arrows: restore?.arrows ?? board.arrows,
      groups: restore?.groups ?? board.groups,
    }
    if (restore) {
      checkGroups(updated)
      checkGraph(updated)
    }
    return { board: updated, undo: { type: 'remove', id: block.id } }
  }

  const { id } = command
  const index = blocks.findIndex((b) => b.id === id)
  const block = blocks[index]
  if (!block) throw new Error(`Missing block ${id}.`)
  switch (command.type) {
    case 'remove': {
      // Keep the original order and membership for undo, without rewinding other blocks' revisions.
      blocks.splice(index, 1)
      const arrows = board.arrows.filter((a) => a.from !== id && a.to !== id)
      const groups = board.groups.flatMap((g) => {
        if (g.arrows?.some((a) => a.to === id)) {
          // A target cannot also be a member of its source group.
          const kept = g.arrows.filter((a) => a.to !== id)
          return [withArrows(g, kept)]
        }
        if (!g.blockIds.includes(id)) return [g]
        const blockIds = g.blockIds.filter((b) => b !== id)
        return blockIds.length ? [{ ...g, blockIds }] : []
      })
      return {
        board: { ...board, blocks, arrows, groups },
        undo: {
          type: 'insert',
          block,
          restore: { index, arrows: board.arrows, groups: board.groups },
        },
      }
    }
    case 'setFolded': {
      if (
        !!block.folded === command.folded ||
        (command.folded && !board.arrows.some((a) => a.from === id))
      )
        return { board, undo: command }
      const updated = { ...block }
      if (command.folded) updated.folded = true
      else delete updated.folded
      blocks[index] = updated
      return {
        board: { ...board, blocks },
        undo: { type: 'setFolded', id, folded: !!block.folded },
      }
    }
    case 'unread':
      if (!!block.unread === command.value) return { board, undo: command }
      blocks[index] = { ...block, unread: command.value }
      return { board: { ...board, blocks }, undo: { type: 'unread', id, value: !!block.unread } }
    case 'attach':
    case 'detach': {
      // The same asset can appear twice, even under different names. Restore
      // the exact slot on undo so the first preview and agent input stay ordered.
      const files = block.files.slice()
      const slot = command.index ?? files.length
      if (!Number.isInteger(slot) || slot < 0 || slot > files.length)
        throw new Error('Invalid attachment position.')
      let undo: Command
      if (command.type === 'attach') {
        files.splice(slot, 0, command.file)
        undo = { type: 'detach', id, index: slot }
      } else {
        const [file] = files.splice(slot, 1)
        if (!file) throw new Error('Missing attachment.')
        undo = { type: 'attach', id, file, index: slot }
      }
      blocks[index] = { ...block, files, rev: block.rev + 1 }
      return { board: { ...board, blocks }, undo }
    }
    case 'resize': {
      const { width } = command
      if (width !== undefined && (!Number.isFinite(width) || width <= 0))
        throw new Error('Invalid width.')
      if (width === block.width) return { board, undo: command }
      blocks[index] = { ...block, width }
      return { board: { ...board, blocks }, undo: { type: 'resize', id, width: block.width } }
    }
    case 'move':
      if (![command.x, command.y].every(Number.isFinite)) throw new Error('Invalid position.')
      if (command.x === block.x && command.y === block.y) return { board, undo: command }
      blocks[index] = { ...block, x: command.x, y: command.y }
      return { board: { ...board, blocks }, undo: { type: 'move', id, x: block.x, y: block.y } }
    case 'edit':
      // Undoing an edit is itself a content change. Layout changes never invalidate a revision.
      if (block.text === command.text && block.title === command.title)
        return { board, undo: command }
      blocks[index] = { ...block, title: command.title, text: command.text, rev: block.rev + 1 }
      return {
        board: { ...board, blocks },
        undo: { type: 'edit', id, title: block.title, text: block.text },
      }
  }
}
