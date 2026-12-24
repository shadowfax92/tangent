/** Draft choices live only in this sheet. A row owns its disposable preview
 * and is replaced whenever the login, inventory or board context changes. */
import { useLayoutEffect, useRef, useState } from 'react'
import {
  type AgentSettings,
  agentIds,
  agents,
  type Profile,
  type Agent,
  type Choice,
  type Catalog,
  type SettingsState,
  type Availability,
  type Login,
  named,
} from '../agents'

const health: Record<string, string> = {
  auth_expired: 'signed out',
  limited: 'rate limited',
  disabled: 'disabled',
  missing: 'missing',
}
function loginKey(login: Login) {
  return login.kind === 'ark-named' ? `ark:${login.name}` : login.kind
}

function AgentRow({
  agent,
  choice,
  change,
  folder,
  profiles,
  missing,
  saving,
}: {
  agent: Agent
  choice: Choice
  change: (value: Choice) => void
  folder?: string
  profiles?: Profile[]
  missing?: string
  saving: boolean
}) {
  const label = agents[agent].name
  const { login, modelId } = choice
  const options = profiles?.filter((p) => p.agent === agent) ?? []
  const first = options.find((p) => p.health === 'ok')
  const pinned = options.find((p) => p.name === named(login))
  const native = login.kind === 'native'
  const checkingArk = !native && !profiles
  const unavailable = native
    ? missing
    : checkingArk
      ? 'Checking Ark…'
      : login.kind === 'ark-auto'
        ? !first
          ? 'No healthy Ark profile. Check Ark or choose Native.'
          : undefined
        : pinned?.health !== 'ok'
          ? 'Profile unavailable. Check Ark or choose another login.'
          : undefined
  const [catalog, setCatalog] = useState<Catalog>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const current = useRef<string | undefined>(undefined)
  useLayoutEffect(
    () => () => {
      const id = current.current
      current.current = undefined
      if (id) void window.tangent.cancelInspection(id)
    },
    [],
  )
  async function preview() {
    if (!folder) return
    const requestId = crypto.randomUUID()
    current.current = requestId
    setLoading(true)
    setError('')
    setCatalog(undefined)
    try {
      const result = await window.tangent.inspect({ agent, login, folder, requestId })
      if (current.current !== requestId) return
      if (login.kind === 'ark-auto' && first?.name !== result.profile)
        setError('Ark selection changed. Check again.')
      else setCatalog(result)
    } catch (reason) {
      if (current.current === requestId)
        setError(reason instanceof Error ? reason.message : 'Cannot load models.')
    } finally {
      if (current.current === requestId) {
        setLoading(false)
        current.current = undefined
      }
    }
  }
  const models = catalog?.options ?? []
  const selected = models.find((option) => option.id === modelId)
  const action = loading ? 'Loading…' : catalog || error ? 'Refresh models' : 'Load models'
  const status =
    unavailable ||
    error ||
    (loading
      ? 'Loading models…'
      : catalog
        ? [
            catalog.profile ? `Ark · ${catalog.profile}` : '',
            catalog.current ? `Preview session · ${catalog.current}` : 'Session model unknown',
          ]
            .filter(Boolean)
            .join(' · ')
        : !folder
          ? 'Open a board to load models.'
          : native
            ? 'Installed'
            : first
              ? 'Available'
              : '')
  return (
    <div className="agent-row">
      <span className="agent" data-agent={agent}>
        {label}
      </span>
      <select
        disabled={saving}
        aria-label={`${label} login`}
        value={loginKey(login)}
        onChange={(event) => {
          const key = event.target.value
          change({
            ...choice,
            login:
              key === 'native' || key === 'ark-auto'
                ? { kind: key }
                : { kind: 'ark-named', name: key.slice(4) },
          })
        }}
      >
        <option value="native">Native</option>
        {(first || login.kind === 'ark-auto') && (
          <option disabled={!first} value="ark-auto">
            Ark automatic · {first ? `currently ${first.name}` : 'unavailable'}
          </option>
        )}
        {login.kind === 'ark-named' && !pinned && (
          <option value={loginKey(login)} disabled>
            Ark · {login.name} · unavailable
          </option>
        )}
        {options.map(({ name, health: state }) => (
          <option key={name} value={`ark:${name}`} disabled={state !== 'ok'}>
            Ark · {name}
            {state !== 'ok' ? ` · ${health[state] ?? 'unavailable'}` : ''}
          </option>
        ))}
      </select>
      <select
        disabled={saving}
        aria-label={`${label} model`}
        value={modelId ?? ''}
        onChange={(event) =>
          change(event.target.value ? { login, modelId: event.target.value } : { login })
        }
      >
        <option value="">Provider default</option>
        {modelId && !selected && (
          <option disabled value={modelId}>
            {modelId} · {catalog ? 'Unavailable' : 'Needs checking'}
          </option>
        )}
        {models.map(({ id, name }) => (
          <option key={id} value={id}>
            {name === id && id !== 'default' ? id : `${name} · ${id}`}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="load-models"
        aria-label={`${action} for ${label}`}
        disabled={!folder || !!unavailable || loading || saving}
        onClick={preview}
      >
        {action}
      </button>
      <div className="agent-status" aria-live="polite">
        <span data-issue={!checkingArk && !!(unavailable || error)}>{status}</span>
        {catalog &&
          catalog.support !== 'selectable' &&
          ' · This version can only use Provider default. Update the CLI or Tangent.'}
        {modelId && !selected && (
          <span data-issue="true">
            {' '}
            · {catalog ? 'Unavailable' : 'Needs checking'}. Runs require confirmation.
          </span>
        )}
        {agent === 'claude' && modelId && /fable/i.test(`${modelId} ${selected?.name}`) && (
          <span data-issue="true"> · Fable may use credits without another prompt.</span>
        )}
      </div>
    </div>
  )
}

export function AgentSheet({
  initial,
  close,
  saved,
  folder,
  boardId,
  workdir,
  reload,
}: {
  initial: SettingsState
  close: () => void
  saved: (settings: AgentSettings) => void
  folder?: string
  boardId?: string
  workdir?: string | null
  reload: (state: SettingsState) => void
}) {
  const sheet = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState(initial.settings?.choices)
  const [previous, setPrevious] = useState(initial.settings?.choices)
  const [available, setAvailable] = useState<Availability>({})
  const [profiles, setProfiles] = useState<Profile[]>()
  const [inventoryError, setInventoryError] = useState('')
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useLayoutEffect(() => {
    sheet.current?.showModal()
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: Check again explicitly invalidates the inventory.
  useLayoutEffect(() => {
    let active = true
    setProfiles(undefined)
    setInventoryError('')
    void window.tangent.availability().then((result) => {
      if (active) setAvailable(result)
    })
    void window.tangent
      .profiles()
      .then((result) => {
        if (active) setProfiles(result)
      })
      .catch((reason) => {
        if (active) {
          setInventoryError(reason.message)
          setProfiles([])
        }
      })
    return () => {
      active = false
    }
  }, [revision])
  async function save() {
    setSaving(true)
    try {
      const result = await window.tangent.saveAgentSettings(
        draft && previous ? { choices: draft, previous } : { repair: true },
      )
      saved(result)
      close()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Cannot save agent settings.')
      setSaving(false)
    }
  }
  async function refresh() {
    const state = await window.tangent.agentSettings()
    setPrevious(state.settings?.choices)
    setDraft(state.settings?.choices)
    setError('')
    setRevision((value) => value + 1)
    reload(state)
  }
  const ark =
    inventoryError ||
    (!profiles
      ? 'Checking Ark…'
      : !profiles.length
        ? 'No Ark profiles.'
        : !profiles.some((p) => p.health === 'ok')
          ? 'No healthy Ark profiles.'
          : 'Ark automatic picks the first healthy profile at launch.')
  return (
    <dialog className="agent-settings" ref={sheet} aria-labelledby="agent-title" onClose={close}>
      <form method="dialog">
        <h3 id="agent-title">Agent settings</h3>
        <button type="submit" className="close-keys" aria-label="Close settings">
          ×
        </button>
      </form>
      <div className="agent-rows">
        {draft && (
          <>
            <p>Native uses this Mac’s regular CLI login. Ark profiles are optional.</p>
            <div className="agent-row headings" aria-hidden="true">
              <span>Agent</span>
              <span>Login</span>
              <span>Model</span>
            </div>
            {agentIds.map((agent) => {
              const choice = draft[agent]
              const inventory = choice.login.kind === 'native' ? null : [revision, profiles]
              return (
                <AgentRow
                  key={JSON.stringify([
                    agent,
                    loginKey(choice.login),
                    folder,
                    boardId,
                    workdir,
                    inventory,
                  ])}
                  agent={agent}
                  choice={choice}
                  folder={folder}
                  saving={saving}
                  profiles={profiles}
                  missing={available[agent]}
                  change={(next) => setDraft({ ...draft, [agent]: next })}
                />
              )
            })}
          </>
        )}
        {(initial.issue || error) && (
          <p role="alert">
            {error || initial.issue}{' '}
            <button className="text-action" type="button" onClick={refresh}>
              Reload
            </button>
          </p>
        )}
      </div>
      <footer>
        {draft && (
          <div>
            <div aria-live="polite" data-issue={!!inventoryError}>
              {ark}{' '}
              <button
                className="text-action"
                type="button"
                onClick={() => setRevision((value) => value + 1)}
              >
                Check again
              </button>
            </div>
            Loading models can contact the provider and create session history.
          </div>
        )}
        <button type="button" className="cancel-agents" onClick={close}>
          Cancel
        </button>
        {(draft || initial.repair) && (
          <button className="save-agents" type="button" disabled={saving} onClick={save}>
            {draft ? 'Save' : 'Back up and reset'}
          </button>
        )}
      </footer>
    </dialog>
  )
}
