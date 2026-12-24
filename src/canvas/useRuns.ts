/** Correlate live events and recovered results with one canvas. The renderer
 * measures each finished answer against the latest committed obstacles. */
import { useReactFlow } from '@xyflow/react'
import { useLayoutEffect, useMemo, useState } from 'react'
import { type Agent, type AgentSettings, type Profile, named } from '../agents'
import type { Board, BoardPath, RunEvent } from '../board-document'
import { planRun } from '../board-document/continuation'
import { withLaunch } from '../board-document/runs'
import type { CanvasNode } from './BlockNode'
import type { BoardHistory } from './history'
import type { FrameNode } from './Groups'
import type { Rect } from './arrange'
import { placementNodes, runSlots, metrics } from './placement'

function automatic(inventory: Profile[] | undefined, agent: Agent) {
  return inventory?.find((p) => p.agent === agent && p.health === 'ok')?.name
}

/** The immutable user choice shared by immediate and measured launch paths. */
export type Launch = { id: string; choices: Agent[]; retry?: string }

type RunContext = {
  folder: string
  directory: string
  busy: boolean
  board: Board
  history: BoardHistory
  notify: (message: string) => void
  preferences?: AgentSettings
  remember: (agents: Agent[]) => void
  path?: BoardPath
}

export function useRuns({
  folder,
  directory,
  busy,
  board,
  history,
  notify,
  preferences,
  remember,
  path,
}: RunContext) {
  const flow = useReactFlow<CanvasNode | FrameNode>()
  const [events, setEvents] = useState(() => new Map<string, RunEvent>())
  const [selection, setSelection] = useState<Agent[]>()
  const picked = selection ?? preferences?.lastUsed ?? []
  const choices = preferences?.choices
  const needsArk = picked.some((id) => choices?.[id].login.kind === 'ark-auto')
  const [inventory, setInventory] = useState<Profile[]>()
  const target = path?.messages.at(-1)?.type === 'user' ? path.inputs.at(-1)?.blockId : undefined
  const reply = path?.messages.some((message) => message.type === 'ai') ? target : undefined

  // Read the automatic choice on selection, never on each keystroke. It is
  // only a prediction. The runner checks health again at launch.
  useLayoutEffect(() => {
    setInventory(undefined)
    if (!reply || !needsArk || !choices) return
    let active = true
    void window.tangent
      .profiles()
      .catch(() => [])
      .then((available) => {
        if (active) setInventory(available)
      })
    return () => {
      active = false
    }
  }, [reply, needsArk, choices])

  const { blocks, arrows, groups, runs, workdir, instructionsRev } = board
  const starts = useMemo(() => {
    if (!target || !path || !choices) return []
    return picked.map((agent) => {
      const choice = choices[agent]
      const profile =
        choice.login.kind === 'ark-auto' ? automatic(inventory, agent) : named(choice.login)
      if (reply && profile === undefined)
        return {
          agent,
          choice,
          description: inventory ? 'has no healthy profile' : 'is checking profiles…',
        }
      const plan = planRun(
        { blocks, arrows, groups, runs, instructionsRev },
        target,
        { agent, choice, profile: profile ?? '', cwd: workdir ?? directory },
        path,
      )
      const description =
        plan.start === 'continued'
          ? 'May continue · checked at launch'
          : `starts from canvas text · ${plan.startReason}`
      return { agent, choice, profile, description }
    })
  }, [
    target,
    path,
    picked,
    choices,
    inventory,
    reply,
    blocks,
    arrows,
    groups,
    runs,
    workdir,
    directory,
    instructionsRev,
  ])

  useLayoutEffect(() => {
    if (busy) return
    let active = true
    function receive(event: RunEvent) {
      if (!active) return
      setEvents((previous) => {
        // A pending snapshot may lag the live subscription. Never downgrade
        // a terminal result to a status while waiting for application.
        const known = previous.get(event.runId)
        if (known && known.type !== 'status') return previous
        if (known && event.type === 'status' && known.sequence >= event.sequence) return previous
        return new Map(previous).set(event.runId, event)
      })
    }
    const unsubscribe = window.tangent.onRun((update) => {
      if (update.folder === folder) receive(update.event)
    })
    // Subscribe first. This closes the gap between load and listener registration,
    // including the case where a failed board switch leaves this workspace mounted.
    if (history.current.runs.some((run) => run.status === 'running')) {
      void window.tangent
        .recoverRuns(folder)
        .then((results) => results.forEach(receive))
        .catch((error) => {
          if (active) notify(error.message)
        })
    }
    return () => {
      active = false
      unsubscribe()
    }
  }, [folder, busy, history, notify])

  useLayoutEffect(() => {
    if (busy) return
    // Drop terminal events after application. The document now owns the
    // answer text, including through undo and redo.
    const pending = new Map(events)
    for (const run of board.runs) {
      if (run.status !== 'running') {
        pending.delete(run.id)
        continue
      }
      const result = events.get(run.id)
      const block = board.blocks.find((b) => b.id === run.blockId)
      if (!block && (!result || result.type === 'status')) {
        // Delete and undo can both remove a prompt while its transport is live.
        void window.tangent.cancelRun(folder, run.id).catch((error) => notify(error.message))
        continue
      }
      if (!result) continue
      if (result.type === 'status') {
        const launched = withLaunch(run, result)
        if (launched !== run) history.update({ type: 'setRun', id: run.id, run: launched })
      } else if (result.type !== 'done' || !block) {
        history.update({ type: 'finishRun', result })
      }
    }
    if (pending.size < events.size) setEvents(pending)
  }, [board.runs, board.blocks, history, events, busy, folder, notify])

  function toggle(agent: Agent) {
    setSelection(picked.includes(agent) ? picked.filter((id) => id !== agent) : [...picked, agent])
  }

  function start({ id: blockId, choices, retry }: Launch, height?: number, obstacles?: Rect[]) {
    const parent = flow.getNode(blockId)
    if (
      busy ||
      !preferences ||
      !choices.length ||
      parent?.type !== 'block' ||
      parent.data.block.author !== 'user'
    )
      return
    // Run again can be on screen while the prompt above it has never mounted.
    // In that case React Flow's measured field still holds the one-line estimate.
    const prior = retry ? history.current.runs.find((run) => run.id === retry) : undefined
    const promptHeight =
      height ?? parent.fullHeight ?? prior?.promptHeight ?? parent.measured?.height
    if (retry && (prior?.status !== 'failed' || prior.blockId !== blockId)) return
    const snapshot = history.current
    const available = retry
      ? { ...snapshot, runs: snapshot.runs.filter((r) => r.id !== retry) }
      : snapshot
    const origin = { ...parent, fullHeight: promptHeight }
    const slots = runSlots(
      origin,
      placementNodes(flow.getNodes()),
      available,
      choices,
      metrics(),
      obstacles,
    )
    const startedAt = new Date().toISOString()
    const commands = slots.map(({ agent, slot }) => ({
      type: 'startRun' as const,
      id: crypto.randomUUID(),
      startedAt,
      blockId,
      agent,
      choice: preferences.choices[agent],
      directory,
      slot,
      promptHeight,
    }))
    // Keep the old failure actionable until its replacement has a slot.
    history.update({
      type: 'batch',
      commands: retry ? [{ type: 'dismissRun', id: retry }, ...commands] : commands,
    })
    setSelection(undefined)
    // The save and launch travel on the same ordered IPC channel. Main
    // flushes all reservations together before opening any ACP session.
    void window.tangent
      .startRuns(
        folder,
        commands.map((command) => command.id),
      )
      .then(() => remember(choices))
      .catch((error) => {
        setEvents((previous) => {
          const next = new Map(previous)
          for (const { id, choice } of commands) {
            next.set(id, {
              type: 'failed',
              runId: id,
              error: error.message.split('\n')[0],
              endedAt: new Date().toISOString(),
              cwd: board.workdir ?? directory,
              profile: named(choice.login),
              choice,
              origin: { start: 'fresh', startReason: 'did not start' },
            })
          }
          return next
        })
      })
  }

  function stop(id: string) {
    void window.tangent.cancelRun(folder, id).catch((error) => notify(error.message))
  }

  // Serialize only the measurement/commit handoff, never agent execution.
  // A slow agent can't hold up a ready sibling. Simultaneous recoveries see
  // the preceding receipt in board order, even before React Flow mounts it.
  function readyAnswer() {
    if (busy) return
    for (const run of board.runs) {
      const result = events.get(run.id)
      if (
        run.status === 'running' &&
        result?.type === 'done' &&
        board.blocks.some((b) => b.id === run.blockId)
      )
        return result
    }
  }

  return {
    answer: readyAnswer(),
    preferences,
    picked,
    starts,
    toggle,
    start,
    stop,
    events,
    dismiss: (id: string) => history.update({ type: 'dismissRun', id }),
  }
}
