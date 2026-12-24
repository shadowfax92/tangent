/** Deterministic transport for hidden tests and development. It never consults Ark. */
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { AgentIssue, agentIds, agents, type Profile } from '../agents'
import { resolveProfile, type Chunk, type Transport, type Launch } from './transport'

type Step = Chunk | { error: string } | { delay: number }
type Turn = Readonly<{ prompt: string; answer: string }>
type Script = (launch: Launch, prompt: string, history: readonly Turn[]) => Step[]

export function demo({ agent }: Launch): Step[] {
  return [
    { activity: 'Reading the board…' },
    { delay: 450 },
    { activity: 'Writing an answer…' },
    { delay: 850 + agentIds.indexOf(agent) * 250 },
    { text: `# A new branch\nThis is a scripted ${agents[agent].name} reply.` },
  ]
}

export function scripted(script: Step[] | Script = demo, late: Step[] = []): Transport {
  const saves = new Map<string, readonly Turn[]>()
  const fixture = process.env.TANGENT_FAKE_SCENARIO
  function options(agent: Launch['agent'], profile: string) {
    return [
      { id: 'fixture-one', name: 'Standard' },
      { id: 'default', name: 'Default' },
      ...(agent === 'claude' && profile !== 'alternate'
        ? [{ id: 'fixture-fable', name: 'Fable' }]
        : []),
    ]
  }
  const transport: Transport = {
    availability: () =>
      fixture === 'no-ark' ? { agy: 'Install agy CLI and relaunch Tangent.' } : {},
    async inspect(request, signal) {
      const profile = await resolveProfile(transport, request, signal)
      await delay(150, undefined, { signal })
      if (request.agent === 'agy')
        return { profile, current: 'fixture-one', support: 'read-only', options: [] }
      return {
        profile,
        current: 'fixture-one',
        support: 'selectable',
        options: options(request.agent, profile),
      }
    },
    async profiles(): Promise<Profile[]> {
      if (fixture === 'no-ark')
        throw new AgentIssue('Ark not installed. Install Ark or select Native.')
      return agentIds.flatMap((agent) => [
        { agent, name: 'scripted', health: 'ok' },
        { agent, name: 'alternate', health: 'ok' },
        { agent, name: 'limited', health: 'limited' },
      ])
    },
    async open(launch, signal, observe) {
      signal?.throwIfAborted()
      const {
        agent,
        profile,
        choice: { modelId },
      } = launch
      const missing = transport.availability()[agent]
      if (missing && !profile) throw new AgentIssue(missing)
      if (modelId && (agent === 'agy' || !options(agent, profile).some((o) => o.id === modelId)))
        throw new AgentIssue('Model unavailable. Refresh models or choose Provider default.')
      const session =
        agent === 'agy'
          ? { id: 'fixture-one', source: 'legacy' as const }
          : {
              id: modelId ?? 'fixture-one',
              source: modelId ? ('setter' as const) : ('config' as const),
            }
      if (session) observe?.({ session })
      const id = randomUUID()
      const saved = launch.forkFrom ? saves.get(launch.forkFrom) : undefined
      const history = saved ?? []

      const controller = new AbortController()
      return {
        id,
        freshReason: launch.forkFrom && !saved ? 'save missing' : undefined,
        async *prompt(prompt) {
          const steps =
            typeof script === 'function'
              ? script(
                  { ...launch, forkFrom: saved ? launch.forkFrom : undefined },
                  prompt,
                  history,
                )
              : script
          let answer = ''
          // Deliberately allow a hostile trailing stream after Stop. The runner
          // must enforce cancellation even when a transport ignores it.
          for (const script of [steps, late]) {
            if (script === late && !controller.signal.aborted) break
            for (const step of script) {
              if (script === steps && controller.signal.aborted) break
              if ('error' in step) throw new Error(step.error)
              if ('delay' in step) {
                await delay(step.delay, undefined, {
                  signal: script === steps ? controller.signal : undefined,
                }).catch(() => undefined)
              } else {
                if ('text' in step) answer += step.text
                yield step
              }
            }
          }
          if (agent === 'claude' && session && !controller.signal.aborted)
            observe?.({
              session,
              reported: {
                source: 'claude-usage',
                id: modelId === 'fixture-fable' ? 'fixture-fable-version' : session.id,
              },
            })
          // Only a completed turn leaves a checkpoint. Appending in place
          // would also teach the parent (and the next sibling) this prompt.
          if (!controller.signal.aborted) saves.set(id, [...history, { prompt, answer }])
        },
        async cancel() {
          controller.abort()
        },
        async close() {},
      }
    },
  }
  return transport
}
