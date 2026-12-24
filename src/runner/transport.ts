/** The runner resolves the login once before planning. Only this boundary
 * can turn a candidate into a verified child or a fresh full-context session. */
import {
  type Agent,
  type Choice,
  type Availability,
  type Catalog,
  type Profile,
  type ModelEvidence,
  chooseProfile,
  named,
} from '../agents'

export type Request = { agent: Agent; choice: Choice; cwd: string }
export type Launch = Request & {
  profile: string
  scope?: { directory: string; boardId: string; runId: string }
  forkFrom?: string
  parent?: { runId: string; model: string }
}
export type Chunk = { activity: string } | { text: string }
export interface Session {
  id: string
  freshReason?: 'save missing' | 'identity unknown' | 'model changed' | 'fork unavailable'
  prompt(text: string): AsyncIterable<Chunk>
  /** Only the owner of a successfully imported, durable answer can authorize reuse. */
  commit?(): void
  cancel(): Promise<void>
  close(): Promise<void>
}
export type Observe = (models: ModelEvidence) => void
export interface Transport {
  availability(): Availability
  profiles(signal?: AbortSignal): Promise<Profile[]>
  inspect(request: Request, signal: AbortSignal): Promise<Catalog>
  shutdown?(): Promise<void>
  open(options: Launch, signal?: AbortSignal, observe?: Observe): Promise<Session>
}

export async function resolveProfile(
  transport: Transport,
  { agent, choice: { login } }: Request,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  if (login.kind === 'native') return ''
  const inventory = await transport.profiles(signal)
  signal?.throwIfAborted()
  return chooseProfile(inventory, agent, named(login))
}
