/** The only reader of a saved card width. The node, its arrows, new-card
 * placement and the inert layout copies must agree on the size of a card,
 * including cards that have never mounted. Pure, so tests need no canvas. */
import type { Block, FileRef, Run } from '../board-document'

/** `base` is the unsaved width. `max` spans three columns and their gaps. */
export type WidthLimits = { base: number; max: number }

type Sizes = { width: number; columnGap: number }

export function widthLimits({ width, columnGap }: Sizes): WidthLimits {
  return { base: width, max: 3 * width + 2 * columnGap }
}

/** More than one card in the run's receipt. */
export function isStacked(run?: Run) {
  return !!run && run.outputs.length > 1
}

type Presentation = { stacked: boolean; editing?: boolean }

/** A natural-size standalone image can resize freely. In a stack it uses
 * the measured strip so decoding it late cannot push into the next block. */
export function imageOf(block: Block, { stacked, editing }: Presentation): FileRef | undefined {
  const [file] = block.files
  if (editing || stacked || block.title || block.text || block.files.length !== 1) return
  return file?.mediaType.startsWith('image/') ? file : undefined
}

// Before text cards could resize, answers with several parts saved widths up
// to and including the base for their indented columns. Nothing else on disk
// tells those apart from a deliberate resize, which always exceeds the base.
export function isIndented({ width }: Block, stacked: boolean, { base }: WidthLimits) {
  return stacked && width !== undefined && width <= base
}

/** The exact width a card draws at. Saved widths outside the text limits come
 * from images that have since gained text, and stay untouched on disk. */
export function cardWidth(block: Block, how: Presentation, limits: WidthLimits) {
  const { width } = block
  if (width === undefined) return limits.base
  if (imageOf(block, how) || isIndented(block, how.stacked, limits)) return width
  return Math.min(limits.max, Math.max(limits.base, width))
}

/** Resting widths for callers that hold the document instead of drawn nodes. */
export function savedWidths(runs: Run[], sizes: Sizes) {
  const limits = widthLimits(sizes)
  const stacked = new Set(runs.filter(isStacked).map(({ id }) => id))
  return (block: Block) =>
    cardWidth(block, { stacked: !!block.runId && stacked.has(block.runId) }, limits)
}

/** Clamp and round one step of a gesture. A column already narrower than the
 * base keeps its own size as the floor, so pressing it never makes it jump. */
export function resized(start: number, delta: number, { base, max }: WidthLimits) {
  return Math.round(Math.min(max, Math.max(Math.min(base, start), start + delta)))
}
