/** One allowlist and one interpretation of account health for all opt-in probes.
 * Adding a registry entry must never opt a new provider into real prompts. */
import { type Agent, profileName } from '../src/agents'

// Public checkouts have no implicit authorization to spend an account's quota.
// Invalid or unset names stay unselected, including for the Electron probes.
function configured(value: string | undefined) {
  const parsed = profileName.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

export const approved = {
  claude: configured(process.env.TANGENT_SMOKE_CLAUDE),
  codex: configured(process.env.TANGENT_SMOKE_CODEX),
  agy: configured(process.env.TANGENT_SMOKE_AGY),
} satisfies Partial<Record<Agent, string | undefined>>
export type Approved = keyof typeof approved

export function skipReason(message: string) {
  if (/rate[ _-]?limit|quota|resource_exhausted/i.test(message)) return 'rate limited'
  if (/signed out|auth_expired|not logged in/i.test(message)) return 'signed out'
}
