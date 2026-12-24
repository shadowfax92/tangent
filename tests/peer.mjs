/** Minimal fake provider for the real bundled acpx client. All state is
 * synthetic, local to the caller's temporary working directory. */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
const mode = existsSync('mode') ? readFileSync('mode', 'utf8') : ''
function log(value) {
  appendFileSync('calls', `${JSON.stringify(value)}\n`)
}
const { CLAUDE_CODE_EXECUTABLE, CODEX_PATH, CODEX_HOME } = process.env
log({
  pid: process.pid,
  home: process.env.HOME,
  argv: process.argv.slice(2),
  CLAUDE_CODE_EXECUTABLE,
  CODEX_PATH,
  CODEX_HOME,
  poison: ['XDG_CONFIG_HOME', 'ANTHROPIC_API_KEY', 'NODE_OPTIONS', 'ARK_KEYCHAIN_DIR'].some(
    (k) => k in process.env,
  ),
})
function emit(data) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...data })}\n`)
}
function control(currentValue) {
  const values = ['first', 'default', 'fixture-fable']
  if (mode === 'ambiguous') values.push('first')
  return [
    {
      id: 'engine',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue,
      options: [
        {
          group: 'featured',
          name: 'Featured',
          options: values.map((value) => ({
            value,
            name: value === 'fixture-fable' ? 'Fable' : value,
            description: 'private-marker',
          })),
        },
      ],
    },
  ]
}
function usage(sessionId, id, extra = {}) {
  emit({
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'usage_update',
        size: 100,
        used: 1,
        _meta: { '_claude/model': id, ...extra },
      },
    },
  })
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  log([method, params.sessionId, params.value])
  const reply = (result) => emit({ id, result })
  switch (method) {
    case 'initialize':
      if (mode === 'noise') process.stdout.write('private-marker\n')
      reply({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: mode === 'no-fork' ? {} : { fork: {} },
        },
        authMethods: [],
      })
      if (mode !== 'anonymous')
        emit({
          method: '_auth/status_update',
          params: {
            authStatus: {
              kind: mode === 'out' ? 'none' : 'account',
              label: 'fixture',
              account: {
                email: mode === 'other' ? 'other@example.invalid' : 'peer@example.invalid',
              },
            },
          },
        })
      if (mode !== 'anonymous')
        emit({
          method: 'auth/status_update',
          params: {
            state:
              mode === 'signed-out'
                ? 'unauthenticated'
                : mode === 'uncertain'
                  ? 'unknown'
                  : 'authenticated',
            accounts: [
              {
                active: true,
                label: 'fixture',
                email: mode === 'other' ? 'other@example.invalid' : 'peer@example.invalid',
                organization: mode === 'workspace' ? 'other' : 'fixture',
              },
            ],
          },
        })
      break
    case 'session/fork':
      if (mode === 'fork-wait') break
      if (mode.startsWith('fork-')) {
        const sessionId = mode === 'fork-other' ? 'different-parent' : params.sessionId
        const auth = mode === 'fork-auth'
        emit({
          id,
          error: {
            code: auth ? -32000 : -32002,
            message: auth ? 'Authentication required' : `Session not found: ${sessionId}`,
            data: mode === 'fork-ambiguous' ? {} : { sessionId },
          },
        })
        break
      }
      reply({ sessionId: `child-${randomUUID()}` })
      break
    case 'session/load':
    case 'session/new': {
      const sessionId = params.sessionId ?? randomUUID()
      if (mode === 'hang') break
      if (mode === 'effort')
        reply({
          sessionId,
          configOptions: [{ ...control('first')[0], id: 'model', category: 'thought_level' }],
        })
      else if (mode === 'legacy')
        reply({
          sessionId,
          models: { currentModelId: 'first', availableModels: [{ modelId: 'first', name: 'One' }] },
        })
      else if (mode === 'empty') reply({ sessionId })
      else
        reply({
          sessionId: mode === 'wrong-child' && params.sessionId ? 'replacement' : sessionId,
          configOptions: control(mode === 'drift' ? 'default' : 'first'),
        })
      usage(sessionId, 'setup')
      break
    }
    case 'session/set_config_option':
      if (mode === 'slow-set') break
      if (mode === 'disconnect') {
        reply({ configOptions: control(params.value) })
        process.exit(0)
      }
      if (mode === 'refuse') {
        emit({ id, error: { code: -32602, message: 'private-marker' } })
        break
      }
      reply(
        mode === 'echo'
          ? {}
          : { configOptions: control(mode === 'mismatch' ? 'first' : params.value) },
      )
      if (['race', 'revoked', 'reverted'].includes(mode))
        for (const value of mode === 'reverted'
          ? ['first', params.value]
          : [mode === 'revoked' ? params.value : 'first']) {
          const configOptions = control(value)
          if (mode === 'revoked') configOptions[0].options[0].options.pop()
          emit({
            method: 'session/update',
            params: {
              sessionId: params.sessionId,
              update: { sessionUpdate: 'config_option_update', configOptions },
            },
          })
        }
      break
    case 'session/prompt':
      // Check the full synthetic request at the wire boundary without logging its text.
      if (mode === 'fork-missing')
        log({
          fullContext:
            params.prompt.length === 1 &&
            params.prompt[0].text === readFileSync('expected', 'utf8'),
        })
      usage('elsewhere', 'foreign')
      usage(params.sessionId, 'first')
      if (mode === 'reports') usage(params.sessionId, 'resolved')
      usage(params.sessionId, 'child', { claudeCode: { parentToolUseId: 'other' } })
      if (mode === 'changes') {
        for (const model of ['fixture-fable', 'first'])
          emit({
            method: 'session/update',
            params: {
              sessionId: params.sessionId,
              update: { sessionUpdate: 'config_option_update', configOptions: control(model) },
            },
          })
      }
      emit({
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Hello' },
          },
        },
      })
      reply({ stopReason: 'end_turn' })
      usage(params.sessionId, 'late')
      break
    default:
      emit({ id, error: { code: -32601, message: 'unsupported' } })
  }
}
