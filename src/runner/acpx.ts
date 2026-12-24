/** Each acquisition owns a single embedded runtime and retained connection.
 * Neither another board nor a retry can inherit its environment or observers. */
import { randomUUID } from 'node:crypto'
import type { AcpRuntimeTurn, AcpSessionRecord } from 'acpx/runtime'
import { AgentIssue, type Catalog, safeIssue } from '../agents'
import { availability, checkGrants, listProfiles, resolveLaunch } from './ark'
import { Connection, confirms, decode, selection, unconfirmed } from './models'
import { saves } from './saves'
import {
  type Launch,
  type Observe,
  type Session,
  type Transport,
  resolveProfile,
} from './transport'

type Route = Awaited<ReturnType<typeof resolveLaunch>>
function issue(error: unknown) {
  if (error instanceof AgentIssue) return error
  if (error instanceof Error && /auth|logged in|sign in|\/login|forbidden/i.test(error.message))
    return new AgentIssue('Login refused. Check the selected CLI or Ark profile outside Tangent.')
  return new AgentIssue(safeIssue(error))
}

async function attempt(
  launch: Launch,
  route: Route,
  signal: AbortSignal,
  preview: boolean,
  timeout: number,
  child?: string,
) {
  const { createAcpRuntime } = await import('acpx/runtime')
  checkGrants()
  signal.throwIfAborted()
  const { agent, cwd } = launch
  const records = new Map<string, AcpSessionRecord>()
  const connection = new Connection(agent, signal)
  let spawned = false
  let closed = false
  let pid: number | undefined
  const runtime = createAcpRuntime({
    ...route.options,
    agentRegistry: { list: () => [agent], resolve: () => route.options.agentCommand },
    // The acpx record includes private argv and protocol content. Provider saves
    // supply continuity. Tangent persists only its checked result and proof.
    sessionStore: {
      async load(id) {
        return structuredClone(records.get(id))
      },
      async save(record) {
        records.set(record.acpxRecordId, structuredClone(record))
      },
    },
    // Catalog discovery never receives board tools or permission grants.
    // Only owner-initiated turns inherit Tangent's existing approval policy.
    ...(preview
      ? {
          permissionMode: 'deny-all',
          nonInteractivePermissions: 'deny',
          fs: false,
          terminal: false,
        }
      : { permissionMode: 'approve-all' }),
    processLifecycle: {
      onBeforeSpawn() {
        signal.throwIfAborted()
        // Reconnection can restore a different model after verification.
        // A replacement must go through a completely new launch.
        if (spawned || closed) throw new AgentIssue('Agent disconnected. Run again.')
        spawned = true
      },
      onSpawned(process) {
        pid = process.pid
        signal.throwIfAborted()
        if (closed) throw new Error()
      },
      onExit() {
        pid = undefined
      },
    },
    onAcpMessage: connection.message,
  })
  let closing: Promise<void> | undefined
  function close() {
    if (closing) return closing
    closed = true
    signal.removeEventListener('abort', stop)
    // ensureSession and admitted controls may ignore cancellation. Bound teardown
    // independently of the turn and kill only this still-owned child if stuck.
    closing = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (pid)
          try {
            process.kill(pid, 'SIGKILL')
          } catch {
            /* already exited */
          }
        resolve()
      }, 1500)
      void runtime
        .shutdown()
        .catch(() => {})
        .finally(() => {
          clearTimeout(timer)
          resolve()
        })
    })
    return closing
  }
  function stop() {
    void close()
  }
  signal.addEventListener('abort', stop, { once: true })
  async function bounded<T>(action: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined
    let abort: () => void = () => {}
    try {
      return await Promise.race([
        action,
        new Promise<never>((_, reject) => {
          abort = () => reject(new AgentIssue('Agent request cancelled.'))
          signal.addEventListener('abort', abort, { once: true })
          if (signal.aborted) abort()
          timer = setTimeout(
            () => reject(new AgentIssue('Agent timed out. Refresh models or run again.')),
            timeout,
          )
        }),
      ])
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  }
  try {
    const attached = await bounded(
      runtime.ensureSession({
        agent,
        cwd,
        mode: 'persistent',
        sessionKey: randomUUID(),
        resumeSessionId: child,
      }),
    )
    const id = attached.backendSessionId
    if (!id || id.length > 512 || id.trim() !== id || (child && id !== child))
      throw new AgentIssue('The agent did not attach the requested session.')
    const status = async () => {
      const state = await bounded(runtime.getStatus({ handle: attached, signal }))
      connection.assert(id)
      if (state.backendSessionId !== id || state.sessionOrigin !== (child ? 'resume' : 'new'))
        throw new AgentIssue('Agent session changed. Run again.')
      return selection(state)
    }
    const start = await status()
    return {
      id,
      start,
      connection,
      close,
      async use(
        observe: Observe,
        save: ReturnType<typeof saves>,
        freshReason?: Session['freshReason'],
      ): Promise<Session> {
        const requested = launch.choice.modelId
        let verified = start
        if (requested) {
          const key = start.key
          if (!key || !start.options.some((o) => o.id === requested))
            throw new AgentIssue('Model unavailable. Refresh models or choose Provider default.')
          try {
            const response = await bounded(
              runtime.setConfigOption({
                handle: attached,
                key,
                value: requested,
                signal,
                assertActive: () => connection.assert(id),
                retainConnection: true,
              }),
            )
            const ack = decode(response.configOptions)
            if (!confirms(ack, key, requested)) throw new AgentIssue(unconfirmed)
            // Let the read loop drain notifications queued alongside the acknowledgement.
            await new Promise<void>((resolve) => setTimeout(resolve, 10))
            verified = await status()
            if (!confirms(verified, key, requested)) throw new AgentIssue(unconfirmed)
          } catch (error) {
            throw error instanceof AgentIssue ? error : new AgentIssue(unconfirmed)
          }
        }
        const admit = () => {
          connection.assert(id, verified)
          if (closed) throw new AgentIssue('Agent disconnected. Run again.')
        }
        admit()
        connection.begin(verified, !!requested, observe)
        const account = connection.accounts.lock()
        let eligible = false
        let turn: AcpRuntimeTurn | undefined
        return {
          id,
          freshReason,
          close,
          commit() {
            if (eligible && !signal.aborted) save.record(id, verified.current, account)
          },
          async cancel() {
            await turn?.cancel()
          },
          async *prompt(text) {
            admit()
            if (turn) throw new AgentIssue('Turn already started.')
            turn = runtime.startTurn({
              handle: attached,
              text,
              mode: 'prompt',
              requestId: randomUUID(),
              signal,
              assertActive: admit,
            })
            for await (const event of turn.events) {
              if (event.type === 'tool_call') yield { activity: 'Using a tool…' }
              if (event.type === 'text_delta') {
                if (event.stream === 'thought') yield { activity: 'Thinking…' }
                else yield { text: event.text }
              }
            }
            const result = await turn.result
            if (result.status === 'failed') throw issue(new Error(result.error.message))
            if (result.status !== 'completed')
              throw new AgentIssue('Agent stopped early. Run again.')
            const final = await status().catch(() => undefined)
            eligible = connection.complete(final)
          },
        }
      },
    }
  } catch (error) {
    await close()
    throw issue(error)
  }
}

async function open(
  userData: string,
  path: string,
  launch: Launch,
  signal: AbortSignal,
  observe: Observe,
  timeout: number,
) {
  const route = await resolveLaunch(path, launch, signal)
  const save = saves(userData, launch, route.identity)
  // A fresh session establishes today's account and default without
  // prompting. Keep it for safe fallback until a distinct child is verified.
  const fresh = await attempt(launch, route, signal, false, timeout)
  let selected: typeof fresh | undefined
  let fork: typeof fresh | undefined
  try {
    const selectFresh = async (reason?: Session['freshReason']) => {
      const session = await fresh.use(observe, save, reason)
      selected = fresh
      return session
    }
    const { parent, forkFrom, choice } = launch
    if (!forkFrom) return await selectFresh()
    if (!parent || !save.matches(fresh.connection.accounts.lock()))
      return await selectFresh('identity unknown')
    if (!choice.modelId && fresh.start.current !== parent.model)
      return await selectFresh('model changed')
    const { forkAgentSession } = await import('acpx/runtime')
    fresh.connection.assert(fresh.id, fresh.start)
    checkGrants()
    let child: string
    try {
      child = (
        await forkAgentSession({
          ...route.options,
          signal,
          timeoutMs: timeout,
          sessionId: forkFrom,
        })
      ).sessionId
    } catch (error) {
      signal.throwIfAborted()
      const failure = error as { code?: unknown; data?: { sessionId?: unknown } } | null
      if (failure?.code === 'ACP_BACKEND_UNSUPPORTED_CONTROL')
        return await selectFresh('fork unavailable')
      // Codex uses the generic resource-not-found code. Only this exact
      // parent can authorize full context on the still-unprompted session.
      const missingParent =
        launch.agent === 'codex'
          ? failure?.code === -32002 && failure.data?.sessionId === forkFrom
          : failure?.code === 'ACP_SESSION_NOT_FOUND'
      if (missingParent) return await selectFresh('save missing')
      throw issue(error)
    }
    if (!child || child === forkFrom || child === fresh.id)
      throw new AgentIssue('The agent did not create a distinct fork.')
    fork = await attempt(launch, route, signal, false, timeout, child)
    fresh.connection.assert(fresh.id, fresh.start)
    if (!fork.connection.accounts.lock()) return await selectFresh('identity unknown')
    if (fork.connection.accounts.current !== fresh.connection.accounts.current)
      throw new AgentIssue('Login changed. Check the selected profile.')
    if (!choice.modelId && fork.start.current !== parent.model)
      return await selectFresh('model changed')
    const session = await fork.use(observe, save)
    selected = fork
    return session
  } finally {
    await Promise.all([fresh, fork].map((item) => (item !== selected ? item?.close() : undefined)))
  }
}

export function acpx(userData: string, path = process.env.PATH ?? '', timeout = 45000): Transport {
  const stopping = new AbortController()
  const pending = new Set<Promise<unknown>>()
  function track<T>(task: Promise<T>) {
    pending.add(task)
    return task.finally(() => pending.delete(task))
  }
  const transport: Transport = {
    availability: () => availability(path),
    profiles: (signal) =>
      track(
        listProfiles(path, signal ? AbortSignal.any([signal, stopping.signal]) : stopping.signal),
      ),
    inspect(request, cancel) {
      const signal = AbortSignal.any([cancel, stopping.signal])
      return track(
        (async (): Promise<Catalog> => {
          const profile = await resolveProfile(transport, request, signal)
          const launch = { ...request, profile }
          const route = await resolveLaunch(path, launch, signal)
          const probe = await attempt(launch, route, signal, true, timeout)
          try {
            const { support, current, options } = probe.start
            return { profile, support, current, options }
          } finally {
            await probe.close()
          }
        })().catch((error) => {
          throw issue(error)
        }),
      )
    },
    open(launch, cancel = new AbortController().signal, observe = () => {}) {
      const signal = AbortSignal.any([cancel, stopping.signal])
      return track(
        open(userData, path, launch, signal, observe, timeout).catch((error) => {
          throw issue(error)
        }),
      )
    },
    async shutdown() {
      stopping.abort()
      await Promise.allSettled(pending)
    },
  }
  return transport
}
