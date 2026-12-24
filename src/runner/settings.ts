/** Only main commits preferences. Legacy omission meant either automatic or
 * unset, so identify the affected rows before the first v2 write. */
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  AgentIssue,
  agentIds,
  choicesSchema,
  profileName,
  sameChoice,
  type AgentSettings,
  type SettingsState,
} from '../agents'

const agent = z.enum(agentIds)
const lastUsed = z
  .array(agent)
  .min(1)
  .max(agentIds.length)
  .refine((ids) => new Set(ids).size === ids.length)
const legacy = z.strictObject({ lastUsed, profiles: z.partialRecord(agent, profileName) })
const settings = z.strictObject({ version: z.literal(2), lastUsed, choices: choicesSchema })
const edit = z.strictObject({ previous: choicesSchema, choices: choicesSchema })
function defaults(
  profiles: Partial<Record<(typeof agentIds)[number], string>> = {},
): AgentSettings {
  function choice(name?: string) {
    return { login: name ? { kind: 'ark-named' as const, name } : { kind: 'native' as const } }
  }
  return {
    version: 2,
    lastUsed: ['claude'],
    choices: {
      claude: choice(profiles.claude),
      codex: choice(profiles.codex),
      agy: choice(profiles.agy),
    },
  }
}

export function readSettings(userData: string): SettingsState {
  let text: string
  try {
    const file = join(userData, 'agents.json')
    // A broken symlink still represents existing choices. Only a missing
    // directory entry is permission to choose the initial native defaults.
    if (!lstatSync(file, { throwIfNoEntry: false })) return { settings: defaults() }
    text = readFileSync(file, 'utf8')
  } catch {
    return { issue: 'Cannot read agent settings. Restore access and Reload.' }
  }
  try {
    const raw = JSON.parse(text)
    if (raw && typeof raw === 'object' && 'version' in raw && raw.version !== 2)
      return {
        issue:
          'Unknown agent settings version. Use a compatible Tangent or restore your file and Reload.',
      }
    const prior = legacy.safeParse(raw)
    if (prior.success) {
      const { profiles, lastUsed } = prior.data
      return {
        settings: { ...defaults(profiles), lastUsed },
        migrated: agentIds.filter((id) => !profiles[id]),
      }
    }
    return { settings: settings.parse(raw) }
  } catch {
    return {
      issue: 'Invalid agent settings. Restore your file and Reload or back up and reset.',
      repair: true,
    }
  }
}

export function loadSettings(userData: string) {
  const state = readSettings(userData)
  if (!state.settings) throw new AgentIssue(state.issue)
  return state.settings
}

export function saveSettings(userData: string, value: AgentSettings) {
  const file = join(userData, 'agents.json')
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(settings.parse(value)), { flag: 'wx', mode: 0o600 })
    renameSync(tmp, file)
    return value
  } catch {
    throw new AgentIssue('Cannot save agent settings. Check storage and permissions.')
  } finally {
    rmSync(tmp, { force: true })
  }
}

// Check just the choices. A run can update lastUsed while a draft is open.
export function editSettings(userData: string, input: unknown) {
  const state = readSettings(userData)
  if (state.repair && z.strictObject({ repair: z.literal(true) }).safeParse(input).success) {
    const file = join(userData, 'agents.json')
    try {
      writeFileSync(`${file}.${randomUUID()}.backup`, readFileSync(file), {
        flag: 'wx',
        mode: 0o600,
      })
    } catch {
      throw new AgentIssue('Cannot back up agent settings. Check storage and permissions.')
    }
    return saveSettings(userData, defaults())
  }
  const current = state.settings
  const parsed = edit.safeParse(input)
  if (
    !current ||
    !parsed.success ||
    agentIds.some((id) => !sameChoice(current.choices[id], parsed.data.previous[id]))
  )
    throw new AgentIssue('Check your agent settings. Reload and try again.')
  return saveSettings(userData, { ...current, choices: parsed.data.choices })
}
