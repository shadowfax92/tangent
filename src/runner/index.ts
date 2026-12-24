/** Main-process runner. A live entry belongs to the request, never to the current
 * window. The board store commits the running record before start can launch a child. */
import { isDeepStrictEqual } from 'node:util'
import {
  type Agent,
  type AgentSettings,
  agents,
  AgentIssue,
  safeIssue,
  named,
  sameChoice,
} from '../agents'
import {
  type Answer,
  type Board,
  type BoardPath,
  originOf,
  pathOf,
  planRun,
  type Run,
  type RunEvent,
  type RunResult,
} from '../board-document'
import { instructionsMatch } from '../board-document/instructions'
import { readAnswer } from './answers'
import { buildPrompt } from './prompt'
import { deliver, prepareOutput, receive } from './results'
import { type Session, type Transport, resolveProfile } from './transport'

type Request = { directory: string; board: Board; runId: string }
type Live = {
  agent: Agent
  directory: string
  boardId: string
  status: Extract<RunEvent, { type: 'status' }>
  opening: AbortController
  session?: Session
}

function checkedPath(board: Board, run: Run) {
  if (!instructionsMatch(board, run))
    throw new AgentIssue('Board instructions changed before launch. Run again.')
  const path = pathOf(board, run.blockId)
  if (path.messages.at(-1)?.type !== 'user' || !isDeepStrictEqual(path.inputs, run.inputs))
    throw new AgentIssue('The path changed before launch.')
  return path
}

/** Owns live requests across window and board changes until one terminal receipt. */
export class Runner {
  private readonly live = new Map<string, Live>()
  private readonly tasks = new Set<Promise<void>>()

  constructor(
    private readonly transport: Transport,
    private readonly preamble: string,
    private readonly emit: (directory: string, event: RunEvent) => void,
  ) {}

  /** Admission uses the one detached snapshot for the entire click. No
   * output or process may start if even the last reservation has gone stale. */
  validateBatch(
    { board, directory }: Omit<Request, 'runId'>,
    ids: string[],
    settings: AgentSettings,
  ) {
    const invalid = new AgentIssue('The path or agent settings changed. Reload and run again.')
    if (!Array.isArray(ids) || !ids.length || ids.length > 3 || new Set(ids).size !== ids.length)
      throw invalid
    const agents: Agent[] = []
    let target: string | undefined
    for (const id of ids) {
      const run = board.runs.find((r) => r.id === id)
      if (
        !run ||
        typeof id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
        this.live.has(id) ||
        run.status !== 'running' ||
        !run.choice ||
        run.models ||
        run.sessionId !== undefined ||
        run.outputs.length ||
        run.endedAt ||
        run.error ||
        run.parentRunId ||
        run.start !== 'fresh' ||
        run.startReason !== 'checking' ||
        agents.includes(run.agent) ||
        (target && target !== run.blockId) ||
        run.cwd !== (board.workdir ?? directory) ||
        !sameChoice(run.choice, settings.choices[run.agent]) ||
        run.profile !== named(run.choice.login)
      )
        throw invalid
      checkedPath(board, run)
      target = run.blockId
      agents.push(run.agent)
    }
    return agents
  }

  start({ directory, board, runId }: Request) {
    const run = board.runs.find((r) => r.id === runId)
    if (run?.status !== 'running' || !run.choice || this.live.has(runId))
      throw new Error('Invalid run request.')
    const path = checkedPath(board, run)
    const output = prepareOutput(directory, runId)
    const active: Live = {
      agent: run.agent,
      directory,
      boardId: board.id,
      opening: new AbortController(),
      status: {
        type: 'status',
        runId,
        profile: run.profile,
        cwd: board.workdir ?? directory,
        activity: 'Checking login…',
        choice: run.choice,
        sequence: 0,
      },
    }
    this.live.set(runId, active)
    // Finish reserving sibling outputs before the first asynchronous handoff.
    const instructions = board.instructions ?? ''
    const task = Promise.resolve().then(() =>
      this.execute(active, board, run.blockId, path, output, instructions),
    )
    this.tasks.add(task)
    return task.finally(() => {
      this.tasks.delete(task)
    })
  }

  private async execute(
    active: Live,
    board: Board,
    blockId: string,
    path: BoardPath,
    output: string,
    instructions: string,
  ) {
    const { directory, agent } = active
    const { runId, cwd, choice } = active.status
    const current = () => this.live.get(runId) === active
    if (!choice || !current()) return
    const name = agents[agent].name
    const progress = (activity: string, changes: Partial<Live['status']> = {}) => {
      if (!current() || (active.status.activity === activity && !Object.keys(changes).length))
        return
      active.status = {
        ...active.status,
        ...changes,
        activity,
        sequence: active.status.sequence + 1,
      }
      this.emit(directory, active.status)
    }
    try {
      const request = { agent, choice, cwd }
      const signal = active.opening.signal
      const profile = await resolveProfile(this.transport, request, signal)
      if (!current()) return
      progress('Checking model…', { profile })
      if (!current()) return
      const plan = planRun(board, blockId, { ...request, profile }, path)
      const parent =
        plan.start === 'continued'
          ? board.runs.find((run) => run.id === plan.parentRunId)
          : undefined
      const candidate = parent?.models?.session
        ? {
            forkFrom: parent.sessionId,
            parent: { runId: parent.id, model: parent.models.session.id },
          }
        : {}
      active.session = await this.transport.open(
        { ...request, profile, scope: { directory, boardId: board.id, runId }, ...candidate },
        signal,
        (models) => progress(active.status.activity, { models }),
      )
      if (!current()) return
      // Acquisition made the final fork decision. Never send a suffix to a fresh session.
      const reason = active.session.freshReason
      const origin = reason ? originOf({ start: 'fresh', startReason: reason }) : originOf(plan)
      progress(`Starting ${name}…`, { origin })
      const fresh = origin.start === 'fresh'
      const prompt = buildPrompt({
        messages: fresh ? path.messages : plan.messages,
        directory,
        output,
        preamble: this.preamble,
        newConversation: fresh,
        instructions,
      })
      progress('Thinking…')
      if (!current()) return
      let text = ''
      for await (const chunk of active.session.prompt(prompt)) {
        if (!current()) return
        if ('activity' in chunk) progress(chunk.activity)
        else {
          progress('Writing an answer…')
          text += chunk.text
        }
      }
      if (!current()) return
      const answer = await readAnswer(directory, runId, text)
      // Stop and shutdown can win during file imports as well as during streaming.
      if (!current()) return
      if (!text.trim() && !answer.blocks) throw new AgentIssue(`${name} returned an empty answer.`)
      this.finish(active, { type: 'done', sessionId: active.session.id, ...answer })
    } catch (error) {
      if (current()) this.finish(active, { type: 'failed', error: safeIssue(error) })
    } finally {
      await active.session?.close().catch(() => undefined)
    }
  }

  // Only main sees every board's live work. A closed board can still be
  // running, or have a terminal receipt that the canvas has yet to apply.
  runningDirectories() {
    return Array.from(this.live.values(), (run) => run.directory)
  }

  cancelAll() {
    for (const id of this.live.keys()) this.cancel(id)
  }

  cancel(runId: string, directory?: string) {
    const active = this.live.get(runId)
    if (!active || (directory && directory !== active.directory)) return
    // Revoke ownership synchronously. Cooperative cancellation may still deliver
    // tokens, an error or even a normal turn completion.
    this.finish(active, { type: 'cancelled' })
    active.opening.abort()
    void active.session?.cancel().catch(() => undefined)
  }

  /** Process exit interrupts work without acknowledging a user cancellation.
   * Keep the running record for recovery and join even sessions still opening. */
  shutdown() {
    if (!this.tasks.size) return this.transport.shutdown?.()
    for (const [id, active] of this.live) {
      this.live.delete(id)
      active.opening.abort()
      void active.session?.cancel().catch(() => undefined)
    }
    return Promise.allSettled(this.tasks).then(() => this.transport.shutdown?.())
  }

  private finish(
    active: Live,
    outcome:
      | ({ type: 'done'; sessionId: string } & Answer)
      | { type: 'failed'; error: string }
      | { type: 'cancelled' },
  ) {
    const {
      directory,
      boardId,
      status: { runId, cwd, profile, origin, choice, models },
    } = active
    this.live.delete(runId)
    const common = {
      runId,
      cwd,
      profile,
      choice,
      ...(models ? { models } : {}),
      origin: origin ?? { start: 'fresh' as const, startReason: 'did not start' },
      endedAt: new Date().toISOString(),
    }
    const result: RunResult = { ...common, ...outcome }
    try {
      // No await between retiring the live entry, atomic rename and notification.
      // A concurrent open therefore observes either a live run or a full receipt.
      deliver(directory, boardId, result)
    } catch {
      this.emit(directory, {
        ...common,
        type: 'failed',
        error: 'Cannot save the result. Check storage and permissions.',
      })
      return
    }
    // A completed protocol turn can still fail import or be cancelled.
    // Only authorize continuation after this exact receipt is durable.
    if (result.type === 'done') active.session?.commit?.()
    this.emit(directory, result)
  }

  recover(directory: string, board: Board): RunEvent[] {
    return board.runs
      .filter((run) => run.status === 'running')
      .map((run) => {
        const active = this.live.get(run.id)
        if (
          active?.directory === directory &&
          active.boardId === board.id &&
          sameChoice(run.choice, active.status.choice)
        )
          return { ...active.status }
        const failed = {
          type: 'failed' as const,
          runId: run.id,
          profile: run.profile,
          cwd: run.cwd,
          choice: run.choice,
          models: run.models,
          origin:
            run.startReason === 'checking'
              ? originOf({ start: 'fresh', startReason: 'start unknown' })
              : undefined,
          endedAt: new Date().toISOString(),
        }
        try {
          return receive(directory, board.id, run) ?? { ...failed, error: 'interrupted' }
        } catch {
          return { ...failed, error: 'Cannot read this run’s result.' }
        }
      })
  }
}
