/** Forecasts and receipts share selection labels. Only the durable receipt
 * can distinguish a confirmed session setting from an answering model. */
import { useId } from 'react'
import { type Agent, agents, type Choice, named } from '../agents'
import type { Run } from '../board-document'

export type Starts = { agent: Agent; choice: Choice; profile?: string; description: string }[]

function loginLabel(choice?: Choice, profile?: string) {
  if (!choice) return profile ? `Ark · ${profile}` : 'Unknown'
  if (choice.login.kind === 'native') return 'Native'
  if (choice.login.kind === 'ark-auto') return `Ark automatic · ${profile || 'pending'}`
  return `Ark · ${named(choice.login)}`
}
export function intent(choice: Choice, profile?: string) {
  return `${loginLabel(choice, profile)} · ${choice.modelId ?? 'Provider default'}`
}

export function StartLines({ starts }: { starts: Starts }) {
  return starts.map(({ agent, choice, profile, description }) => (
    <div key={agent} className="agent" data-agent={agent}>
      <div className="forecast" title={intent(choice, profile)}>
        {agents[agent].name} · {intent(choice, profile)}
        <div>{description}</div>
      </div>
    </div>
  ))
}

export function RunOrigin({ run }: { run: Run }) {
  const details = useId()
  const count = run.inputs.length
  const reason =
    run.startReason && run.startReason !== 'first run'
      ? run.startReason
      : `${count} ${count === 1 ? 'block' : 'blocks'}`
  const login = loginLabel(run.choice, run.profile)
  const { session, reported, selectionChanged, finalSelection, multipleReports } = run.models ?? {}
  const requested = run.choice ? (run.choice.modelId ?? 'Provider default') : 'Not recorded'
  const summary = reported
    ? `Reported ${reported.id}`
    : session
      ? `Session ${session.id}`
      : run.status === 'done'
        ? 'Answer model unknown'
        : requested
  const difference = reported && session && reported.id !== session.id
  return (
    <>
      <small className="run-start" title={run.startReason}>
        {run.start === 'continued'
          ? 'Continues its conversation'
          : reason === 'checking'
            ? 'Checking start…'
            : reason === 'did not start'
              ? 'Did not start'
              : reason === 'start unknown'
                ? 'Start unknown'
                : `From canvas text · ${reason}`}
      </small>
      <button
        type="button"
        className="model-summary nodrag nopan"
        aria-label={`${agents[run.agent].name} run details`}
        popoverTarget={details}
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        {login} · {summary}
      </button>
      <div
        popover="auto"
        role="dialog"
        aria-label="Run details"
        id={details}
        className="model-details nodrag nopan nowheel"
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <strong>{agents[run.agent].name} · Run details</strong>
        <dl>
          <dt>Login</dt>
          <dd>{login}</dd>
          <dt>Requested</dt>
          <dd>{requested}</dd>
          <dt>Session at start</dt>
          <dd>{session?.id ?? 'Unknown'}</dd>
          <dt>Last reported</dt>
          <dd>{reported?.id ?? 'Unknown'}</dd>
          {selectionChanged && (
            <>
              <dt>Session changed</dt>
              <dd>{finalSelection ?? 'Unknown'}</dd>
            </>
          )}
        </dl>
        {difference && <p>Reported ID differs. A short name can resolve to a version.</p>}
        {multipleReports && <p>The agent reported multiple model IDs.</p>}
        <button
          type="button"
          className="close-details"
          popoverTarget={details}
          popoverTargetAction="hide"
        >
          Close
        </button>
      </div>
    </>
  )
}
