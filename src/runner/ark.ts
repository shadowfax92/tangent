/** Main's private executable resolver. Discovery, forks and turns receive the
 * same child environment. No credentials or launch argv cross the bridge. */
import { execFile } from 'node:child_process'
import { accessSync, constants, statSync, realpathSync } from 'node:fs'
import { userInfo } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import {
  type Agent,
  agentIds,
  agents,
  type Profile,
  profileName,
  AgentIssue,
  safeIssue,
  type Availability,
  named,
} from '../agents'
import { privateProtocol } from './protocol'
import type { Launch } from './transport'

const execute = promisify(execFile)
const { homedir: home, username, shell } = userInfo()

function normalize(path = '') {
  return [
    ...new Set(
      path
        .split(':')
        .filter(
          (dir) =>
            isAbsolute(dir) &&
            !/\/shim(s)?\/?$|\/node_modules\/\.bin\/?$/.test(dir) &&
            dir !== process.env.ARK_SHIM_DIR,
        ),
    ),
  ].join(':')
}
function base(path: string) {
  return {
    HOME: home,
    USER: username,
    LOGNAME: username,
    SHELL: shell || '/bin/zsh',
    LANG: 'en_US.UTF-8',
    PATH: path,
  }
}

// Finder has a minimal PATH. Run only the user's login shell and discard
// everything except its search path, even for a profile-launched Tangent.
export async function loginPath(loginShell = shell || '/bin/zsh') {
  const inherited = normalize(process.env.PATH)
  try {
    const { stdout } = await execute(
      loginShell,
      ['-ilc', 'printf "\\nTANGENT_PATH=%s\\n" "$PATH"'],
      { cwd: home, env: base(inherited), timeout: 5000 },
    )
    return normalize(/^TANGENT_PATH=(.+)$/m.exec(stdout)?.[1]) || inherited
  } catch {
    return inherited
  }
}
function executable(file: string) {
  try {
    accessSync(file, constants.X_OK)
    return isAbsolute(file) && statSync(file).isFile()
  } catch {
    return false
  }
}
function find(path: string, name: string, cwd?: string) {
  for (const dir of normalize(path).split(':')) {
    if (!dir || dir === cwd) continue
    const candidate = join(dir, name)
    if (executable(candidate)) return candidate
  }
}
function nativeTool(path: string, agent: Agent, cwd?: string) {
  const tool = find(path, agent, cwd)
  if (!tool) throw new AgentIssue(`Install ${agents[agent].name} CLI and relaunch Tangent.`)
  return tool
}
function adapter(path: string, agent: Agent, cwd?: string) {
  const entry = agents[agent]
  if (!('adapter' in entry)) return
  const node = find(path, 'node', cwd)
  if (!node) throw new AgentIssue('Install Node.js and relaunch Tangent.')
  try {
    return [node, require.resolve(entry.adapter)]
  } catch {
    throw new AgentIssue(`Missing ${entry.name} adapter. Reinstall Tangent.`)
  }
}
export function availability(path: string) {
  const errors: Availability = {}
  for (const agent of agentIds) {
    try {
      nativeTool(path, agent)
      adapter(path, agent)
    } catch (error) {
      errors[agent] = safeIssue(error)
    }
  }
  return errors
}
async function ark(path: string, args: string[], cwd?: string, signal?: AbortSignal) {
  const binary = find(path, 'ark', cwd)
  if (!binary) throw new AgentIssue('Ark not installed. Install Ark or select Native.')
  try {
    const { stdout } = await execute(binary, args, {
      cwd: cwd ?? home,
      env: base(path),
      signal,
      timeout: 15000,
      killSignal: 'SIGKILL',
      maxBuffer: 2 ** 21,
    })
    return JSON.parse(stdout) as unknown
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new AgentIssue('Invalid Ark response. Update Ark and check again.')
    if ((error as { killed?: boolean }).killed) throw new AgentIssue('Ark timed out. Check again.')
    throw new AgentIssue('Ark failed. Check the selected profile and sign-in.')
  }
}

export async function listProfiles(path: string, signal?: AbortSignal): Promise<Profile[]> {
  const result = z
    .object({
      schema_version: z.literal(1),
      profiles: z
        .array(
          z.object({
            tool: z.string(),
            profile: profileName,
            enabled: z.boolean(),
            exists: z.boolean(),
            health: z.string(),
          }),
        )
        .max(2000),
    })
    .safeParse(await ark(path, ['ls', '--json', '--all', '--no-persist'], undefined, signal))
  const invalid = new AgentIssue('Invalid Ark inventory. Update Ark and check again.')
  if (!result.success) throw invalid
  const seen = new Set<string>()
  const rows: Profile[] = []
  for (const p of result.data.profiles) {
    const agent = agentIds.find((id) => id === p.tool)
    if (!agent) continue
    const key = `${agent}:${p.profile}`
    if (seen.has(key)) throw invalid
    seen.add(key)
    const health = ['ok', 'auth_expired', 'limited', 'missing', 'disabled'].includes(p.health)
      ? p.health
      : 'unknown'
    rows.push({
      agent,
      name: p.profile,
      health: !p.exists ? 'missing' : !p.enabled ? 'disabled' : health,
    })
  }
  return rows
}

async function prepare(path: string, { agent, profile, cwd }: Launch, signal: AbortSignal) {
  const raw = await ark(
    path,
    [
      'prepare',
      agent,
      '-p',
      profile,
      '--skip-sync',
      '--json',
      ...(agent === 'agy' ? ['--', ...agents.agy.args] : []),
    ],
    cwd,
    signal,
  )
  const invalid = new AgentIssue('Invalid Ark isolation plan. Update Ark and check the profile.')
  const parsed = z
    .object({
      schema_version: z.literal(1),
      provider: z.literal('ark'),
      tool: z.literal(agent),
      profile: z.literal(profile),
      home: z.string().refine(isAbsolute),
      env: z.record(z.string(), z.string()),
      unset_env: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)),
      executable: z.string(),
      command: z.tuple([z.string().min(1)], z.string()),
      leading_args: z.array(z.string()),
      merged_args: z.array(z.string()),
    })
    .safeParse(raw)
  if (!parsed.success) throw invalid
  const p = parsed.data
  const env = p.env
  const args = [...p.leading_args, ...p.command.slice(1), ...p.merged_args]
  const allowed = {
    claude: ['CLAUDE_CONFIG_DIR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR', 'ARK_KEYCHAIN_DIR', 'PATH'],
    codex: ['CODEX_HOME'],
    agy: ['HOME', 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE', 'AGY_CLI_DISABLE_AUTO_UPDATE'],
  }
  if (Object.keys(env).some((key) => !allowed[agent].includes(key))) throw invalid
  if (
    agent === 'claude' &&
    (env.CLAUDE_CONFIG_DIR !== p.home ||
      env.CLAUDE_SECURESTORAGE_CONFIG_DIR !== p.home ||
      (env.ARK_KEYCHAIN_DIR !== undefined && env.ARK_KEYCHAIN_DIR !== p.home) ||
      (env.PATH !== undefined &&
        (!env.ARK_KEYCHAIN_DIR || env.PATH.split(':').some((dir) => !isAbsolute(dir)))))
  )
    throw invalid
  if (agent === 'codex' && env.CODEX_HOME !== p.home) throw invalid
  if (agent === 'agy') {
    // Ark supplies a relative path from ~/.gemini, which may begin with ../.
    // A second flag in the configured command could override its isolation.
    const relative = p.leading_args[0]?.match(/^--app_data_dir=(.+)$/)?.[1]
    if (
      !relative ||
      isAbsolute(relative) ||
      resolve(home, '.gemini', relative) !== p.home ||
      args.filter((arg) => /^--?app[-_]data[-_]dir(?:=|$)/.test(arg)).length !== 1 ||
      p.merged_args.filter((arg) => arg === 'acp').length !== 1 ||
      !executable(p.executable) ||
      env.HOME !== home ||
      env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE !== 'true' ||
      !['AGY_ADC_AUTH', 'GEMINI_API_KEY', 'AGY_LLM_GATEWAY_URL'].every((key) =>
        p.unset_env.includes(key),
      )
    )
      throw invalid
  }
  return { env, unset: p.unset_env, argv: [p.executable, ...args], scope: p.home }
}

export function checkGrants() {
  // acpx promotes these even with an empty allow list and explicit blocks.
  if (Object.keys(process.env).some((key) => key.startsWith('ACPX_AUTH_')))
    throw new AgentIssue('Relaunch Tangent in a clean environment without ACPX_AUTH_ grants.')
}

export async function resolveLaunch(search: string, request: Launch, signal: AbortSignal) {
  checkGrants()
  signal.throwIfAborted()
  const path = normalize(search)
  const {
    agent,
    choice: { login },
    cwd,
    profile,
  } = request
  if (!isAbsolute(cwd) || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory())
    throw new AgentIssue('The board working folder is missing.')
  const command = adapter(path, agent, cwd)
  let agentCommand: string[]
  let unset: string[] = []
  let scope = home
  const env: Record<string, string> = base(path)
  if (login.kind === 'native') {
    if (profile) throw new AgentIssue('Check your Native login choice.')
    const tool = nativeTool(path, agent, cwd)
    if (agent === 'claude') env.CLAUDE_CODE_EXECUTABLE = tool
    if (agent === 'codex') env.CODEX_PATH = tool
    agentCommand = command ?? [tool, ...agents.agy.args]
  } else {
    if (!profileName.safeParse(profile).success || (named(login) && named(login) !== profile))
      throw new AgentIssue('Check your Ark profile.')
    const plan = await prepare(path, request, signal)
    unset = plan.unset
    scope = plan.scope
    Object.assign(env, plan.env)
    agentCommand = command ?? plan.argv
  }
  const binaries = [
    agentCommand[0],
    command?.[1],
    env.CLAUDE_CODE_EXECUTABLE,
    env.CODEX_PATH,
  ].flatMap((file) => {
    if (!file) return []
    const stat = statSync(file)
    return [[realpathSync(file), stat.ino, stat.mtimeMs]]
  })
  return {
    identity: [scope, binaries, env.ARK_KEYCHAIN_DIR, env.PATH],
    options: {
      agentCommand,
      launchProcess: privateProtocol(agentCommand),
      cwd,
      agentProcessEnv: env,
      agentProcessEnvAllow: [],
      agentProcessEnvBlock: [
        ...unset,
        ...Object.keys(process.env).filter((key) =>
          /^(XDG_|LC_|LANGUAGE$|TZ$|TMP(DIR)?$|TEMP$)/.test(key),
        ),
      ],
    },
  }
}
