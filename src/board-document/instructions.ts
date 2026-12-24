/** Instruction identity is shared by reservations, launch validation and save reuse. */
import type { Board, Run } from './format'

type Revision = Pick<Board, 'instructionsRev'>

// An absent counter identifies the original empty prompt on legacy boards.
export function instructionsMatch(board: Revision, run: Pick<Run, 'instructionsRev'>) {
  return (board.instructionsRev ?? 0) === (run.instructionsRev ?? 0)
}

// Never wrap a counter from an imported document or publish an unsafe
// integer. At that limit only the instruction field becomes read-only.
export function canEditInstructions(board: Revision) {
  return board.instructionsRev !== Number.MAX_SAFE_INTEGER
}

/** Blank drafts persist as typed, but do not change a prompt or invalidate a save. */
export function effectiveInstructions(value?: string): string {
  return value?.trim() ? value : ''
}
