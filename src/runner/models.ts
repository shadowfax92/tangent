/** ACP model evidence stays local to one connection. The runtime can echo an
 * unconfirmed setter into status, so also follow responses and replacements
 * in wire order. No raw notification is forwarded or saved by Tangent. */
import { z } from 'zod'
import type { AcpRuntimeStatus } from 'acpx/runtime'
import { type Agent, AgentIssue, type ModelEvidence, identifier, type Catalog } from '../agents'
import type { Observe } from './transport'

const option = z.object({ value: identifier, name: z.string().max(1024) })
const group = z.object({ group: identifier, options: z.array(option).min(1).max(500) })
const controls = z
  .array(
    z.object({
      id: identifier,
      category: z.string().nullish(),
      type: z.string(),
      options: z.unknown().optional(),
      currentValue: z.unknown().optional(),
    }),
  )
  .max(200)
type Selection = Omit<Catalog, 'profile'> & { key?: string }
const unknown: Selection = { support: 'unknown', options: [] }

export function decode(raw: unknown, legacy?: string): Selection {
  const parsed = controls.safeParse(raw ?? [])
  if (!parsed.success) return unknown
  const list = parsed.data
  if (new Set(list.map((o) => o.id)).size !== list.length) return unknown
  const candidates = list.filter((o) => o.category === 'model' || (!o.category && o.id === 'model'))
  if (!candidates.length) {
    // acpx builds a legacy currentModelId even from an unrelated select
    // named "model". A conflicting category rules out that fallback.
    if (!list.some((o) => o.id === 'model') && legacy && identifier.safeParse(legacy).success)
      return { support: 'read-only', current: legacy, options: [] }
    return unknown
  }
  const control = candidates[0]
  if (!control || candidates.length !== 1 || control.type !== 'select') return unknown
  const current = identifier.safeParse(control.currentValue)
  const flat = z.array(option).max(500).safeParse(control.options)
  const groups = z.array(group).max(100).safeParse(control.options)
  const entries = flat.success ? flat.data : groups.data?.flatMap((g) => g.options)
  if (
    !current.success ||
    !entries?.length ||
    entries.length > 500 ||
    new Set(entries.map((o) => o.value)).size !== entries.length
  )
    return unknown
  return {
    key: control.id,
    current: current.data,
    support: 'selectable',
    options: entries.map(({ value, name }) => ({
      id: value,
      name: name.length <= 150 && identifier.safeParse(name).success ? name : value,
    })),
  }
}
export function selection(status: AcpRuntimeStatus) {
  return decode(status.details?.configOptions, status.models?.currentModelId)
}
export const unconfirmed = 'Model not confirmed. Refresh models or choose Provider default.'
function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}
export function confirms(selection: Selection, key: string, value: string) {
  return (
    selection.key === key &&
    selection.current === value &&
    selection.options.some((o) => o.id === value)
  )
}

// Codex publishes both formats independently. The standard one can be the
// only source of workspace identity. Keep both snapshots private, and never
// collapse an inconclusive or conflicting pair to the shared email.
function identity(account: Record<string, unknown>) {
  const fields = [
    account.email,
    account.organization,
    account.organizationId,
    account.workspace,
    account.workspaceId,
    account.id,
  ]
  if (!fields[0] || fields.some((v) => v != null && !identifier.safeParse(v).success)) return
  return fields
}
class Accounts {
  private readonly snapshots = new Map<string, unknown[]>()
  private uncertain = false
  changed = false
  signedOut = false
  private locked?: string
  update(method: string, p: Record<string, unknown>) {
    const legacy = method === '_auth/status_update'
    const status = legacy ? fields(p.authStatus) : p
    const kind = legacy ? status.kind : status.state
    if (['none', 'unauthenticated', 'forbidden'].includes(String(kind))) this.signedOut = true
    const active = Array.isArray(status.accounts)
      ? status.accounts.map(fields).filter((a) => a.active === true)
      : []
    const account =
      legacy && kind === 'account'
        ? fields(status.account)
        : kind === 'authenticated' && active.length === 1
          ? active[0]
          : undefined
    const next = account && identity(account)
    if (!next) this.uncertain = true
    else {
      for (const [source, previous] of this.snapshots) {
        if (
          previous.some(
            (value, i) =>
              value !== next[i] && (source === method || (value != null && next[i] != null)),
          )
        )
          this.changed = true
      }
      this.snapshots.set(method, next)
    }
    if (this.locked && this.locked !== this.current) this.changed = true
  }
  get current() {
    if (!this.snapshots.size || this.uncertain || this.changed || this.signedOut) return undefined
    return JSON.stringify([
      this.snapshots.get('_auth/status_update'),
      this.snapshots.get('auth/status_update'),
    ])
  }
  lock() {
    this.locked = this.current
    return this.locked
  }
}

/** Observer hooks cannot reject a send. Record conflicts here and recheck
 * synchronously at both acpx admission boundaries before dispatch. */
export class Connection {
  id?: string
  readonly accounts = new Accounts()
  private acknowledged?: Selection
  private revoked = false
  private setup?: unknown
  private setter?: unknown
  private prompt?: unknown
  private incorrect = false
  private submitted = false
  private finished = false
  private latest?: Selection
  private start?: Selection
  private models: ModelEvidence = {}
  private observe?: Observe
  constructor(
    private readonly agent: Agent,
    private readonly signal: AbortSignal,
  ) {}
  private publish(update: ModelEvidence) {
    if (this.signal.aborted) return
    this.models = { ...this.models, ...update }
    this.observe?.(this.models)
  }
  private configuration(next: Selection) {
    this.latest = next
    // Once withdrawn, a pin needs a new setter acknowledgement. A later
    // replacement that switches back cannot repair this attempt.
    const ack = this.acknowledged
    if (ack?.key && ack.current && !confirms(next, ack.key, ack.current)) this.revoked = true
    if (
      this.start &&
      (this.revoked ||
        this.start.current !== next.current ||
        this.start.key !== next.key ||
        this.models.selectionChanged)
    ) {
      this.publish({ selectionChanged: true, finalSelection: next.current })
    }
  }
  message = (direction: string, message: unknown) => {
    if (this.signal.aborted || this.finished) return
    const { method, id, params, result } = fields(message)
    const p = fields(params)
    if (direction === 'outbound') {
      if (method === 'session/new' || method === 'session/load' || method === 'session/resume') {
        this.setup = id
        if (typeof p.sessionId === 'string') this.id = p.sessionId
      }
      if (method === 'session/set_config_option') this.setter = id
      if (method === 'session/prompt' && p.sessionId === this.id) {
        this.prompt = id
        this.submitted = true
      }
      return
    }
    if (method === '_auth/status_update' || method === 'auth/status_update')
      this.accounts.update(method, p)
    if (id != null && !method) {
      if (id === this.setup || id === this.setter) {
        const reply = fields(result)
        if (reply.sessionId !== undefined && this.id && this.id !== reply.sessionId)
          this.incorrect = true
        if (typeof reply.sessionId === 'string') this.id = reply.sessionId
        if (id === this.setter) {
          this.acknowledged = this.latest = decode(reply.configOptions)
          this.setter = undefined
        } else this.setup = undefined
      }
      if (id === this.prompt) this.prompt = undefined
    }
    if (method !== 'session/update' || !this.id || p.sessionId !== this.id) return
    const update = fields(p.update)
    if (update.sessionUpdate === 'config_option_update')
      this.configuration(decode(update.configOptions))
    if (this.agent !== 'claude' || this.prompt == null || update.sessionUpdate !== 'usage_update')
      return
    const meta = fields(update._meta)
    const report = identifier.safeParse(meta['_claude/model'])
    if (
      !report.success ||
      report.data === '<synthetic>' ||
      [p, fields(p._meta), update, meta, fields(meta.claude), fields(meta.claudeCode)].some((obj) =>
        Object.keys(obj).some((k) => /parent|subagent|autonomous|background/i.test(k)),
      )
    )
      return
    const previous = this.models.reported?.id
    this.publish({
      ...(previous && previous !== report.data ? { multipleReports: true as const } : {}),
      reported: { id: report.data, source: 'claude-usage' },
    })
  }
  assert(id: string, expected?: Selection) {
    this.signal.throwIfAborted()
    if (this.incorrect || this.id !== id)
      throw new AgentIssue('The agent attached the wrong session. Run again.')
    if (this.accounts.signedOut || this.accounts.changed)
      throw new AgentIssue('Login unavailable or changed. Check your CLI or Ark sign-in.')
    if (
      this.revoked ||
      (expected &&
        this.latest &&
        (this.latest.key !== expected.key || this.latest.current !== expected.current))
    )
      throw new AgentIssue(unconfirmed)
  }
  begin(start: Selection, pinned: boolean, observe: Observe) {
    this.start = start
    this.observe = observe
    if (start.current)
      this.publish({
        session: { id: start.current, source: pinned ? 'setter' : start.key ? 'config' : 'legacy' },
      })
  }
  complete(final?: Selection) {
    this.prompt = undefined
    this.finished = true
    if (final) this.configuration(final)
    return (
      this.submitted &&
      !!final?.current &&
      !this.accounts.changed &&
      !this.accounts.signedOut &&
      !this.models.selectionChanged &&
      !this.models.multipleReports &&
      (!this.models.reported || this.models.reported.id === final.current)
    )
  }
}
