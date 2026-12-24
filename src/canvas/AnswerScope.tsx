/** One ordinary arrow owns the choice. The canvas and Path panel expose
 * the same command even when a group hides either endpoint. */
import type { Arrow } from '../board-document'

/** Count only descendants, excluding the source. A whole-answer arrow
 * remains editable at zero if the last generated link was removed. */
export type AnswerLink = { arrow: Arrow; label: string; count: number }
export type SetParts = (id: string, parts: boolean) => void

export function AnswerScope({
  link: { arrow, label, count },
  change,
}: {
  link: AnswerLink
  change: SetParts
}) {
  return (
    <fieldset className="answer-scope" aria-label={`Context from ${label}`}>
      <div className="scope-source">
        <strong title={label}>{label}</strong>
        <span>{arrow.parts ? `+${count} ${count === 1 ? 'part' : 'parts'}` : '1 card'}</span>
      </div>
      <div className="scope-options">
        <button type="button" aria-pressed={!!arrow.parts} onClick={() => change(arrow.id, true)}>
          Whole answer
        </button>
        <button type="button" aria-pressed={!arrow.parts} onClick={() => change(arrow.id, false)}>
          This card only
        </button>
      </div>
      <p>
        {arrow.parts
          ? 'Includes nested parts and their files.'
          : 'A continuing agent still remembers the other parts in its saved session.'}
      </p>
    </fieldset>
  )
}
