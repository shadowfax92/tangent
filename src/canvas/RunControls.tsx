/** Run UI sits in board coordinates but outside React Flow's selectable graph.
 * Only a completed answer creates selectable nodes and permanent arrows. */
import { getBezierPath, ViewportPortal } from '@xyflow/react'
import { useEffect, useState } from 'react'
import { agentIds, agents, sameChoice } from '../agents'
import type { Run } from '../board-document'
import type { CanvasNode } from './BlockNode'
import { shortcuts } from './keys'
import { freeSlot, hasRunCard, metrics, runPosition } from './placement'
import type { useRuns } from './useRuns'
import { RunOrigin, StartLines, intent } from './RunOrigin'

type Controls = ReturnType<typeof useRuns>

function Elapsed({ since }: { since: string }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000))
  return (
    <time>
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </time>
  )
}

function RunCard({ run, parent, controls }: { run: Run; parent: CanvasNode; controls: Controls }) {
  const size = metrics()
  const { x, y } = runPosition(parent.position, run, parent.fullHeight, size)
  const [path] = getBezierPath({
    sourceX: parent.position.x + (parent.measured?.width ?? size.width) / 2,
    // The reserved row clears the full prompt, even when only its title shows.
    sourceY: parent.position.y + (parent.measured?.height ?? size.height),
    targetX: x + size.width / 2,
    targetY: y,
  })
  return (
    <>
      <svg className="run-arrow" aria-hidden="true">
        <path d={path} markerEnd="url(#arrow-head)" />
      </svg>
      <RunCardBody
        run={run}
        controls={controls}
        overview={parent.data.compact}
        position={{ left: x, top: y }}
      />
    </>
  )
}

// A failed run can have a multi-line error. Measure the same card even
// when a collapsed group currently hides the prompt and all its runs.
export function RunCardBody({
  run,
  controls,
  overview,
  position,
}: {
  run: Run
  controls?: Controls
  overview?: boolean
  position?: { left: number; top: number }
}) {
  const event = controls?.events.get(run.id)
  const next = controls?.preferences?.choices[run.agent]
  const failed = run.status === 'failed'
  const compact = overview && !failed
  return (
    <div className="run-card nopan" data-compact={compact} style={position}>
      <div className="agent" data-agent={run.agent}>
        {compact ? 'Running ·' : run.agent}
        {failed ? (
          <strong>Failed</strong>
        ) : (
          <>
            <Elapsed since={run.startedAt} />
            <button
              type="button"
              className="stop"
              aria-label={`Stop ${agents[run.agent].name}`}
              onClick={() => controls?.stop(run.id)}
            />
          </>
        )}
      </div>
      {failed ? (
        <>
          <RunOrigin run={run} />
          <div className="run-error" title={run.error}>
            {run.error}
          </div>
          <div className="retry-choice">
            {next && !sameChoice(next, run.choice) ? `Next · ${intent(next)}` : ''}
          </div>
          <div className="retry">
            <button
              type="button"
              disabled={!next}
              onClick={() =>
                controls?.start({ id: run.blockId, choices: [run.agent], retry: run.id })
              }
            >
              Run again
            </button>
            <button type="button" onClick={() => controls?.dismiss(run.id)}>
              Dismiss
            </button>
          </div>
        </>
      ) : compact ? null : (
        <>
          <div className="activity" aria-live="polite">
            {event?.type === 'status' ? event.activity : `Starting ${agents[run.agent].name}…`}
          </div>
          <div className="progress" />
          <RunOrigin run={run} />
        </>
      )}
    </div>
  )
}

export function RunControls({
  controls,
  nodes,
  runs,
  selected,
  reply,
}: {
  controls: Controls
  nodes: CanvasNode[]
  runs: Run[]
  selected?: string
  reply: (parent: CanvasNode) => void
}) {
  const { picked, toggle, start } = controls
  const parent = nodes.find((node) => node.id === selected)
  return (
    <ViewportPortal>
      {runs.map((run) => {
        if (!hasRunCard(run)) return null
        const node = nodes.find((n) => n.id === run.blockId)
        return node && <RunCard key={run.id} run={run} parent={node} controls={controls} />
      })}
      {parent?.type === 'block' && parent.measured?.height && (
        <div
          className="run-bar nopan"
          style={{
            left: parent.position.x,
            top: parent.position.y + parent.measured.height,
          }}
        >
          {parent.data.block.author === 'ai' ? (
            <button type="button" onClick={() => reply(parent)}>
              Reply <span>Tab</span>
            </button>
          ) : (
            <>
              {agentIds.map((agent) => (
                <button
                  key={agent}
                  type="button"
                  className="agent"
                  data-agent={agent}
                  aria-pressed={picked.includes(agent)}
                  onClick={() => toggle(agent)}
                >
                  {agents[agent].name}
                </button>
              ))}
              <button
                type="button"
                className="run"
                disabled={!picked.length}
                onClick={() => start({ id: parent.id, choices: picked })}
              >
                Run <span>{shortcuts.run[0]}</span>
              </button>
              {picked.length > 0 && (
                <div className="run-origin" data-occupied={freeSlot(parent, nodes, runs) !== 0}>
                  <StartLines starts={controls.starts} />
                </div>
              )}
            </>
          )}
        </div>
      )}
    </ViewportPortal>
  )
}

export function StopAll({ count, stop }: { count: number; stop: () => void }) {
  if (!count) return null
  return (
    <div className="stop-all">
      {count} running
      <button type="button" onClick={stop}>
        Stop all <span>{shortcuts.stop[0]}</span>
      </button>
    </div>
  )
}
