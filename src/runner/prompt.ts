/** Resolve board-owned files here, even when the agent is working in a different repository. */
import { resolve } from 'node:path'
import type { PathMessage } from '../board-document'
import { effectiveInstructions } from '../board-document/instructions'

/** The actual session mode and its frozen board input, after any fork fallback. */
type Prompt = {
  messages: PathMessage[]
  directory: string
  output: string
  preamble: string
  newConversation: boolean
  instructions: string
}

export function buildPrompt({
  messages,
  directory,
  output,
  preamble,
  newConversation,
  instructions,
}: Prompt) {
  const target = messages.at(-1)
  if (!target) throw new Error('A prompt needs a message.')
  const lines = messages.map(({ references, ...message }) =>
    JSON.stringify({
      ...message,
      references: references && {
        attachments: references.attachments.map((file) => resolve(directory, file)),
      },
    }),
  )
  if (newConversation) lines.unshift(preamble.trim())
  // Keep even message-shaped text on a single separate line. The last line
  // remains the target and output location described by the shipped skill.
  const text = effectiveInstructions(instructions)
  if (text) {
    const value = JSON.stringify(text)
      .replaceAll('\u2028', '\\u2028')
      .replaceAll('\u2029', '\\u2029')
    lines.push(`Board instructions for this turn (JSON string) ${value}`)
  }
  lines.push(`Reply to message ${target.id}. Your output folder is ${JSON.stringify(output)}.`)
  return lines.join('\n')
}
