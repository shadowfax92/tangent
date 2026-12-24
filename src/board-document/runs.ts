/** The document owns run transitions. A durable result can arrive live, on reopen, or both. */
import type { Block, Board, Run } from './format'
import { answerIds } from './answerParts'
import { arrowIds } from './graph'
import { pathOf } from './path'
import type { Command } from './commands'
import { type Choice, named, sameChoice, choiceSchema, validSelection } from '../agents'

type Origin = Pick<Run, 'start' | 'startReason' | 'parentRunId'>
// Older receipts and interruptions may have no launch decision. A new one
// replaces the whole prediction, including a parent lost to launch fallback.
type Launch = Pick<Run, 'profile' | 'cwd' | 'choice' | 'models'> & { origin?: Origin }
export function withLaunch(run: Run, { profile, cwd, origin, choice, models }: Launch): Run {
  if (!sameChoice(choice, run.choice)) throw new Error('Run choice mismatch.')
  const { start, startReason, parentRunId } = origin ?? run
  if (
    models?.session?.id === run.models?.session?.id &&
    models?.session?.source === run.models?.session?.source &&
    models?.reported?.id === run.models?.reported?.id &&
    models?.multipleReports === run.models?.multipleReports &&
    models?.selectionChanged === run.models?.selectionChanged &&
    models?.finalSelection === run.models?.finalSelection &&
    profile === run.profile &&
    cwd === run.cwd &&
    start === run.start &&
    startReason === run.startReason &&
    parentRunId === run.parentRunId
  )
    return run
  return { ...run, profile, cwd, models, start, startReason, parentRunId }
}

// Keep prompts and provider ids out of status events. Only a completed run
// owns a save that a later branch can use.
export function originOf(plan: Origin): Origin {
  return plan.start === 'continued'
    ? { start: 'continued', parentRunId: plan.parentRunId }
    : { start: 'fresh', startReason: plan.startReason }
}

// Checked answers are already in depth-first order. Parent indexes are local
// to this array so a provider's ids never enter the board's graph namespace.
export type AnswerBlock = Pick<Block, 'title' | 'text' | 'files'> & { parent?: number }
export type Answer = {
  text: string
  // Text-only receipts from earlier versions also omit blocks.
  blocks?: AnswerBlock[]
  warning?: string
}
export type AnswerPosition = Pick<Block, 'x' | 'y' | 'width'>

export type RunResult = Launch & { runId: string; endedAt: string } & (
    | ({ type: 'done'; sessionId: string } & Answer)
    | { type: 'failed'; error: string }
    | { type: 'cancelled' }
  )
export type RunEvent =
  RunResult | (Launch & { type: 'status'; runId: string; activity: string; sequence: number })
export type RunCommand =
  | {
      type: 'startRun'
      id: string
      blockId: string
      startedAt: string
      slot: number
      promptHeight?: number
      agent: Run['agent']
      choice: Choice
      directory?: string
    }
  | { type: 'finishRun'; result: RunResult; position?: AnswerPosition | AnswerPosition[] }
  | { type: 'setRun'; id: string; run?: Run }
  | { type: 'dismissRun'; id: string }

// The editor and the agent speak the same Markdown heading convention.
export function contentOf(value: string): Pick<Block, 'title' | 'text'> {
  if (!value.startsWith('# ')) return { text: value }
  const end = value.indexOf('\n')
  return end < 0
    ? { title: value.slice(2), text: '' }
    : { title: value.slice(2, end).replace(/\r$/, ''), text: value.slice(end + 1) }
}

export function changeRun(board: Board, command: RunCommand): { board: Board; undo: Command } {
  const id = command.type === 'finishRun' ? command.result.runId : command.id
  const previous = board.runs.find((run) => run.id === id)
  const unchanged = { board, undo: { type: 'batch', commands: [] } as Command }
  function replace(run?: Run): { board: Board; undo: Command } {
    const runs = run
      ? previous
        ? board.runs.map((r) => (r === previous ? run : r))
        : [...board.runs, run]
      : board.runs.filter((r) => r !== previous)
    return { board: { ...board, runs }, undo: { type: 'setRun', id, run: previous } }
  }
  if (command.type === 'setRun') return replace(command.run)
  if (command.type === 'startRun') {
    const { blockId, slot, startedAt, promptHeight } = command
    if (previous || !Number.isSafeInteger(slot) || slot < 0) throw new Error('Invalid run.')
    if (promptHeight !== undefined && (!Number.isFinite(promptHeight) || promptHeight <= 0))
      throw new Error('Invalid prompt height.')
    if (board.blocks.find((block) => block.id === blockId)?.author !== 'user')
      throw new Error('Run an agent on one of your own blocks.')
    const cwd = board.workdir ?? command.directory ?? ''
    const path = pathOf(board, blockId)
    const choice = choiceSchema.parse(command.choice)
    return replace({
      id,
      blockId,
      slot,
      promptHeight,
      startedAt,
      agent: command.agent,
      // A reservation is not authorization to attach a provider save.
      start: 'fresh',
      startReason: 'checking',
      choice,
      status: 'running',
      // Store only the identity of the launch text, even after Clear or recovery.
      ...(board.instructionsRev && { instructionsRev: board.instructionsRev }),
      inputs: path.inputs,
      outputs: [],
      // Pin an explicit choice before IPC. Main resolves automatic selection at launch.
      profile: named(choice.login),
      cwd,
    })
  }
  if (command.type === 'dismissRun')
    return previous?.status === 'failed' ? replace({ ...previous, status: 'cancelled' }) : unchanged
  if (previous?.status !== 'running') return unchanged

  const { result, position } = command
  if (!validSelection({ ...result, agent: previous.agent }))
    throw new Error('Invalid run evidence.')
  const { endedAt } = result
  const finished = { ...withLaunch(previous, result), endedAt }
  if (result.type === 'failed')
    return replace({ ...finished, status: 'failed', error: result.error })
  if (result.type === 'cancelled' || !board.blocks.some((b) => b.id === previous.blockId))
    return replace({ ...finished, status: 'cancelled' })
  if (!position) throw new Error('Missing answer position.')
  const parts = result.blocks ?? [{ ...contentOf(result.text), files: [] }]
  const positions = Array.isArray(position) ? position : [position]
  if (!parts.length || parts.length !== positions.length) throw new Error('Missing answer layout.')

  const blocks: Block[] = []
  const taken = arrowIds(board)
  const arrows: Board['arrows'] = []
  for (const [index, part] of parts.entries()) {
    const point = positions[index]
    if (!point) throw new Error('Missing answer position.')
    // The paired IDs let future arrows distinguish original answer structure
    // from manual connections, including after a save or recovery.
    const ids = answerIds(id, index)
    const from = part.parent === undefined ? previous.blockId : blocks[part.parent]?.id
    if (!from) throw new Error('Invalid answer parent.')
    const block: Block = {
      id: ids.block,
      runId: id,
      author: 'ai',
      unread: true,
      createdAt: endedAt,
      files: part.files,
      rev: 1,
      ...point,
      title: part.title,
      text: part.text,
    }
    const arrow = { id: ids.arrow, from, to: block.id }
    if (board.blocks.some((b) => b.id === block.id) || taken.has(arrow.id))
      throw new Error('Duplicate answer id.')
    blocks.push(block)
    arrows.push(arrow)
  }
  const next = replace({
    ...finished,
    status: 'done',
    sessionId: result.sessionId,
    // A format error belongs to the run, never to the text sent down this path.
    error: result.warning,
    outputs: blocks.map(({ id: blockId, rev }) => ({ blockId, rev })),
  }).board
  // Decide at landing, including recovery. An outgoing group must receive
  // the answer even if the user expanded it while the agent was working.
  // Its only ancestors flow through the prompt, so this cannot close a loop.
  const groups = board.groups.map((group) =>
    (group.collapsed || group.arrows) && group.blockIds.includes(previous.blockId)
      ? { ...group, blockIds: [...group.blockIds, ...blocks.map((block) => block.id)] }
      : group,
  )
  // Removing children first lets redo restore every edge and membership in order.
  // Keep the historical run done so recovery cannot undo the owner's undo.
  return {
    board: {
      ...next,
      groups,
      blocks: [...board.blocks, ...blocks],
      arrows: [...board.arrows, ...arrows],
    },
    undo: {
      type: 'batch',
      commands: blocks.map(({ id }) => ({ type: 'remove' as const, id })).reverse(),
    },
  }
}
