/** A run's folder is the mailbox between main and any future canvas for this board.
 * Never follow a board-provided symlink or use an unchecked id as a path. */
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { selectionFields, validSelection, sameChoice } from '../agents'
import { type Run, fileRef, type RunResult } from '../board-document'
import { maxBlocks } from '../board-document/answerParts'

function folder(directory: string, runId: string, create = false) {
  if (!/^[a-zA-Z0-9_-]+$/.test(runId)) throw new Error('Invalid run id.')
  const runs = join(directory, 'runs')
  const path = join(runs, runId)
  if (create && !lstatSync(runs, { throwIfNoEntry: false })) mkdirSync(runs)
  if (!lstatSync(runs).isDirectory()) throw new Error('Invalid runs directory.')
  // A fresh session may never overwrite an earlier run or its output.
  if (create) mkdirSync(path)
  if (!lstatSync(path).isDirectory()) throw new Error('Invalid run directory.')
  return path
}

export function prepareOutput(directory: string, runId: string) {
  const out = join(folder(directory, runId, true), 'out')
  mkdirSync(out)
  return out
}

export function deliver(directory: string, boardId: string, result: RunResult) {
  const path = folder(directory, result.runId)
  const tmp = join(path, `.${randomUUID()}.tmp`)
  try {
    writeFileSync(tmp, JSON.stringify({ boardId, ...result }), { flag: 'wx' })
    renameSync(tmp, join(path, 'result.json'))
  } finally {
    rmSync(tmp, { force: true })
  }
}

const common = {
  ...selectionFields,
  boardId: z.string(),
  runId: z.string(),
  profile: z.string(),
  cwd: z.string(),
  // A board switched away before the first status still needs the actual
  // launch decision, especially when the predicted fork was unavailable.
  origin: z
    .object({
      start: z.enum(['fresh', 'continued']),
      startReason: z.string().optional(),
      parentRunId: z.string().optional(),
    })
    .optional(),
  endedAt: z.iso.datetime(),
}
const receipt = z.discriminatedUnion('type', [
  z.object({
    ...common,
    type: z.literal('done'),
    sessionId: z.string().min(1),
    text: z.string(),
    warning: z.string().optional(),
    // Recover the checked snapshot, never reread an agent's mutable output.
    blocks: z
      .array(
        z.strictObject({
          title: z.string().optional(),
          text: z.string(),
          files: z.array(
            fileRef.extend({
              path: z.string().regex(/^assets\/[a-f0-9]{64}(?:\.[^/]*)?$/),
            }),
          ),
          parent: z.int().nonnegative().optional(),
        }),
      )
      .min(1)
      .max(maxBlocks)
      .refine((blocks) =>
        blocks.every(({ parent }, index) => parent === undefined || parent < index),
      )
      .optional(),
  }),
  z.object({ ...common, type: z.literal('failed'), error: z.string() }),
  z.object({ ...common, type: z.literal('cancelled') }),
])

export function receive(directory: string, boardId: string, run: Run): RunResult | undefined {
  const runId = run.id
  try {
    const path = join(folder(directory, runId), 'result.json')
    if (!lstatSync(path).isFile()) throw new Error()
    const result = receipt.parse(JSON.parse(readFileSync(path, 'utf8')))
    if (result.type === 'done' && !result.blocks && !result.text) throw new Error()
    if (result.boardId !== boardId || result.runId !== runId) throw new Error()
    if (!sameChoice(result.choice, run.choice) || !validSelection({ ...result, agent: run.agent }))
      throw new Error()
    return result
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw new Error('Cannot read this run’s result.')
  }
}
