/** Shared registry for the document, canvas and runner. Only main resolves package
 * paths and handles the private Ark launch plan. The renderer never receives credentials. */
import { z } from 'zod'
export const agents = {
  claude: { name: 'Claude', adapter: '@agentclientprotocol/claude-agent-acp/dist/index.js' },
  codex: { name: 'Codex', adapter: '@agentclientprotocol/codex-acp/dist/index.js' },
  agy: { name: 'agy', args: ['acp'] },
} as const

export type Agent = keyof typeof agents
export const agentIds = Object.keys(agents) as Agent[]

// Preserve opaque identifiers exactly. Neither previews nor stored pins may
// turn whitespace, terminal controls or login links into selectable values.
export const identifier = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) =>
      value.trim() === value &&
      !/[\p{Cc}\p{Cf}]|:\/\/|(?:bearer |sk-[a-z\d]{12}|token=)/iu.test(value),
  )
export const profileName = identifier.refine(
  (value) => value.length <= 256 && !value.startsWith('-'),
)
export const loginSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('native') }),
  z.strictObject({ kind: z.literal('ark-auto') }),
  z.strictObject({ kind: z.literal('ark-named'), name: profileName }),
])
export const choiceSchema = z.strictObject({ login: loginSchema, modelId: identifier.optional() })
export const choicesSchema = z.strictObject({
  claude: choiceSchema,
  codex: choiceSchema,
  agy: choiceSchema,
})
export type RunTarget = { agent: Agent; choice: Choice; profile: string; cwd: string }
export type Login = z.infer<typeof loginSchema>
export type Choice = z.infer<typeof choiceSchema>
export type Choices = z.infer<typeof choicesSchema>
export type AgentSettings = { version: 2; lastUsed: Agent[]; choices: Choices }
export type SettingsState = {
  settings?: AgentSettings
  migrated?: Agent[]
  issue?: string
  repair?: boolean
}
export type SettingsEdit = { previous: Choices; choices: Choices } | { repair: true }

export function named(login: Login) {
  return login.kind === 'ark-named' ? login.name : ''
}
export function sameChoice(a?: Choice, b?: Choice) {
  return (
    a?.login.kind === b?.login.kind &&
    a?.modelId === b?.modelId &&
    (!a || !b || named(a.login) === named(b.login))
  )
}

export type Profile = { agent: Agent; name: string; health: string }

export function chooseProfile(profiles: Profile[], agent: Agent, requested?: string) {
  const candidates = profiles.filter(
    (p) => p.agent === agent && (!requested || p.name === requested),
  )
  const healthy = candidates.find((p) => p.health === 'ok')
  if (healthy) return healthy.name
  const label = agents[agent].name
  if (!requested && candidates.length > 1)
    throw new AgentIssue(`No healthy ${label} profile in ark.`)
  const profile = candidates[0]
  const subject = `${label} profile ${requested || profile?.name || ''}`.trim()
  if (!profile || profile.health === 'missing')
    throw new AgentIssue(`${subject} is missing in ark.`)
  if (profile.health === 'auth_expired')
    throw new AgentIssue(`${subject} is signed out. Sign in to ark.`)
  if (profile.health === 'limited') throw new AgentIssue(`${subject} is rate limited.`)
  throw new AgentIssue(`${subject} is unavailable (${profile.health}).`)
}

/** Selection and response attribution are independent. A setter confirms only
 * the former, and an answer may report a versioned expansion of the pin. */
export const evidenceSchema = z
  .strictObject({
    session: z
      .strictObject({ id: identifier, source: z.enum(['config', 'legacy', 'setter']) })
      .optional(),
    reported: z.strictObject({ id: identifier, source: z.literal('claude-usage') }).optional(),
    multipleReports: z.literal(true).optional(),
    selectionChanged: z.literal(true).optional(),
    finalSelection: identifier.optional(),
  })
  .refine((m) => (!m.multipleReports || m.reported) && (!m.finalSelection || m.selectionChanged))
export type ModelEvidence = z.infer<typeof evidenceSchema>
export const selectionFields = {
  choice: choiceSchema.optional(),
  models: evidenceSchema.optional(),
}

export function validSelection(value: {
  choice?: Choice
  models?: ModelEvidence
  profile: string
  agent?: Agent
  status?: string
  type?: string
}) {
  const { choice, models, profile } = value
  if (!choice) return !models
  const done = (value.status ?? value.type) === 'done'
  if (choice.login.kind === 'native' && profile) return false
  if (choice.login.kind === 'ark-named' && named(choice.login) !== profile) return false
  if (
    choice.login.kind === 'ark-auto' &&
    (profile || done || models) &&
    !profileName.safeParse(profile).success
  )
    return false
  if (models?.reported && value.agent && value.agent !== 'claude') return false
  const confirmed = models?.session?.source === 'setter'
  if (confirmed && models?.session?.id !== choice.modelId) return false
  return !done || !choice.modelId || confirmed
}

export type Availability = Partial<Record<Agent, string>>
export type Catalog = {
  profile: string
  current?: string
  support: 'selectable' | 'read-only' | 'unknown'
  options: { id: string; name: string }[]
}
export const inspectSchema = z.strictObject({
  requestId: z.uuid(),
  agent: z.enum(agentIds),
  login: loginSchema,
  folder: z.string().min(1).max(512),
})
export type Inspection = z.infer<typeof inspectSchema>
/** Only messages constructed at a known boundary can leave main. */
export class AgentIssue extends Error {}
export function safeIssue(error: unknown) {
  return error instanceof AgentIssue
    ? error.message
    : 'Agent failed. Check your login and update the CLI or Tangent.'
}
