/** The complete version 1 wire format. Keep the TypeScript types and runtime reader in sync. */
import { z } from 'zod'
import { agentIds, selectionFields, validSelection } from '../agents'
import { effectiveInstructions } from './instructions'
import { branchOwners, checkGraph } from './graph'
import { checkGroups } from './groups'

const id = z.string().min(1)
const time = z.iso.datetime({ offset: true })
const revision = z.int().nonnegative()
export const fileRef = z.strictObject({
  name: z.string(),
  path: z
    .string()
    .min(1)
    .refine(
      (path) => !path.startsWith('/') && !path.split('/').includes('..'),
      'File paths must stay inside the board folder',
    ),
  mediaType: z.string(),
})
const block = z.strictObject({
  id,
  author: z.enum(['user', 'ai']),
  title: z.string().optional(),
  text: z.string(),
  files: z.array(fileRef),
  x: z.number(),
  y: z.number(),
  width: z.number().positive().optional(),
  rev: revision,
  createdAt: time,
  runId: id.optional(),
  unread: z.boolean().optional(),
  folded: z.boolean().optional(),
})
// Absent means the original single-card behavior. Only an explicit opt-in
// writes a new key that earlier strict v1 readers would refuse.
const arrow = z.strictObject({ id, from: id, to: id, parts: z.literal(true).optional() })
const groupArrow = z.strictObject({ id, to: id })
const group = z.strictObject({
  id,
  title: z.string(),
  blockIds: z.array(id),
  collapsed: z.boolean(),
  // Omit the key until used so existing v1 boards still open in earlier builds.
  arrows: z.array(groupArrow).min(1).optional(),
})

// These are historical references. A block in a run may since have been deleted.
const references = z.array(z.strictObject({ blockId: id, rev: revision }))
const run = z
  .strictObject({
    id,
    blockId: id,
    agent: z.enum(agentIds),
    profile: z.string(),
    ...selectionFields,
    cwd: z.string(),
    slot: z.int().nonnegative(),
    // A canvas-space fallback for recovery. Earlier v1 boards have only a column.
    promptHeight: z.number().positive().optional(),
    start: z.enum(['fresh', 'continued']),
    startReason: z.string().optional(),
    parentRunId: id.optional(),
    instructionsRev: z.int().positive().optional(),
    inputs: references,
    outputs: references,
    status: z.enum(['running', 'done', 'failed', 'cancelled']),
    sessionId: z.string().optional(),
    startedAt: time,
    endedAt: time.optional(),
    error: z.string().optional(),
  })
  .refine(validSelection, 'Invalid login or model evidence')

const document = z.strictObject({
  version: z.literal(1),
  id,
  title: z.string(),
  workdir: z.string().nullable(),
  instructions: z.string().optional(),
  instructionsRev: z.int().positive().optional(),
  blocks: z.array(block),
  arrows: z.array(arrow),
  groups: z.array(group),
  runs: z.array(run),
  view: z.strictObject({ x: z.number(), y: z.number(), zoom: z.number().positive() }),
})

export type Board = z.infer<typeof document>
export type Block = z.infer<typeof block>
export type Arrow = z.infer<typeof arrow>
export type FileRef = z.infer<typeof fileRef>
export type GroupArrow = z.infer<typeof groupArrow>
export type Group = z.infer<typeof group>
export type Run = z.infer<typeof run>

export function emptyBoard(id: string, title = 'Untitled'): Board {
  return {
    version: 1,
    id,
    title,
    workdir: null,
    blocks: [],
    arrows: [],
    groups: [],
    runs: [],
    view: { x: 0, y: 0, zoom: 1 },
  }
}

function validate(input: unknown): Board {
  if (input && typeof input === 'object' && 'version' in input && input.version !== 1) {
    throw new Error(`Unsupported board version ${input.version}. Tangent reads version 1.`)
  }
  const result = document.safeParse(input)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new Error(`Invalid board.json at ${issue?.path.join('.') || 'root'}: ${issue?.message}`)
  }
  const board = result.data
  // Missing revisions are legacy empty prompts. A running turn may predate
  // the current text, but it can never have seen a future revision.
  if (effectiveInstructions(board.instructions) && !board.instructionsRev)
    throw new Error('Invalid board.json: board instructions require a revision.')
  if (board.runs.some((run) => (run.instructionsRev ?? 0) > (board.instructionsRev ?? 0)))
    throw new Error('Invalid board.json: run instructions revision exceeds the board revision.')
  if (board.instructions === '') delete board.instructions
  for (const field of ['blocks', 'arrows', 'groups', 'runs'] as const) {
    const items = board[field]
    if (new Set(items.map((item) => item.id)).size !== items.length) {
      throw new Error(`Duplicate id in ${field}.`)
    }
  }
  checkGroups(board)
  checkGraph(board)
  // Normalize only the validated copy. A stale fold on a leaf would silently
  // hide the next answer. Omit open choices for older strict v1 readers.
  const parents = branchOwners(board)
  for (const block of board.blocks) {
    if (!block.folded || !parents.has(block.id)) delete block.folded
  }
  return board
}

export function parse(json: string): Board {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    throw new Error('Cannot read board.json. It is not valid JSON.')
  }
  return validate(data)
}

export function serialize(board: Board): string {
  return `${JSON.stringify(validate(board), null, 2)}\n`
}
