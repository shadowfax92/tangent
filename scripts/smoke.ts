/** Opt-in probes, each with its own temporary board, app data and sessions.
 * Report only marker matches or answer statistics, never adapter text or Ark plans. */
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agents, chooseProfile } from '../src/agents'
import { BoardStore } from '../src/board-store'
import { acpx } from '../src/runner/acpx'
import type { Launch, Transport } from '../src/runner/transport'
import { checkAnswer, type Probe, probes } from './answers'
import { checkFlow, checkStop, probeApp } from './smoke-ui'
import { approved, type Approved, skipReason } from './smoke-profiles'

async function checkFork(transport: Transport, launch: Launch) {
  let model: string | undefined
  const used = new Set<string>()
  const label = agents[launch.agent].name
  async function turn(text: string, forkFrom?: string) {
    const stage = ['parent', 'first child', 'second child'][used.size]
    if (!stage) throw new Error('Unexpected stage')
    console.log(label, launch.profile, 'checking', stage)
    const session = await transport.open(
      {
        ...launch,
        forkFrom,
        scope: { boardId: 'smoke', runId: stage, directory: launch.cwd },
        parent: forkFrom && model ? { runId: 'parent', model } : undefined,
      },
      undefined,
      (evidence) => {
        if (!forkFrom) model = evidence.session?.id
      },
    )
    try {
      if (session.freshReason) throw new Error('Unverified fork')
      if (used.has(session.id)) throw new Error('Duplicate save')
      used.add(session.id)
      let reply = ''
      for await (const chunk of session.prompt(`${text} Do not use tools or files.`)) {
        if ('text' in chunk) reply += chunk.text
      }
      session.commit?.()
      return { id: session.id, reply: reply.toUpperCase() }
    } finally {
      await session.close()
    }
  }

  // No marker appears in the last prompt. Finish the first sibling before
  // forking again so accidentally advancing the parent would be observable.
  const word = `PLUM${randomBytes(3).toString('hex').toUpperCase()}`
  const other = `MINT${randomBytes(3).toString('hex').toUpperCase()}`
  const parent = await turn(`Remember marker ${word}. Reply only with that marker.`)
  if (!parent.reply.includes(word)) throw new Error('Unexpected reply')
  const recall = 'List all markers I have given you in this conversation. Reply with markers only.'
  const first = await turn(`Also remember marker ${other}. ${recall}`, parent.id)
  if (!first.reply.includes(word) || !first.reply.includes(other))
    throw new Error('Unexpected reply')
  const second = await turn(recall, parent.id)
  if (!second.reply.includes(word) || second.reply.includes(other))
    throw new Error('Unexpected reply')
  console.log(
    label,
    launch.profile,
    'PASS',
    `parent ${word}, first ${word} + ${other}, second ${word} only`,
  )
}

async function smoke(agent: Approved, fork: boolean, probe?: Probe) {
  // An omitted profile would let chooseProfile select any healthy account.
  const profile = approved[agent]
  if (!profile) throw new Error('Missing approved Ark profile')
  const root = mkdtempSync(join(tmpdir(), 'tangent-smoke-'))
  const transport = acpx(join(root, 'profile'))
  const name = agents[agent].name
  try {
    const inventory = await transport.profiles()
    try {
      chooseProfile(inventory, agent, profile)
    } catch (error) {
      console.log('SKIPPED', error instanceof Error ? error.message : name)
      return
    }
    const store = new BoardStore(join(root, 'boards'), () => {})
    if (probe) {
      const { valid, ...stats } = await checkAnswer(agent, profile, probe, store, transport)
      console.log(valid ? 'PASS' : 'MISS', agent, profile, probe, JSON.stringify(stats))
      if (!valid) process.exitCode = 1
      return
    }
    const cwd = store.directory(store.create().id)
    if (fork) {
      await checkFork(transport, {
        cwd,
        profile,
        agent,
        choice: { login: { kind: 'ark-named', name: profile } },
      })
      return
    }
    const session = await transport.open({
      cwd,
      profile,
      agent,
      choice: { login: { kind: 'ark-named', name: profile } },
    })
    try {
      let reply = ''
      for await (const chunk of session.prompt(
        'Reply with only TANGENT_OK. Do not use any tools.',
      )) {
        if ('text' in chunk) reply += chunk.text
      }
      if (reply.trim() !== 'TANGENT_OK') throw new Error('Unexpected reply')
      console.log(name, profile, 'TANGENT_OK')
      console.log('Session', session.id)
    } finally {
      await session.close()
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : ''
    const skip = skipReason(detail)
    if (skip) {
      console.log('SKIPPED', name, profile, skip)
      return
    }
    const reason =
      detail.startsWith('ark ') || detail.startsWith('Invalid launch plan')
        ? 'Ark profile setup failed'
        : detail === 'Unexpected reply'
          ? detail
          : 'ACP session failed'
    console.error('FAILED', name, profile, reason)
    process.exitCode = 1
  } finally {
    await transport.shutdown?.()
    rmSync(root, { recursive: true, force: true })
  }
}

async function main() {
  const args = process.argv.slice(2)
  const mode = args[0]?.startsWith('--') ? args.shift() : undefined
  const [target, probe] = args
  if (mode === '--flow') {
    if (args.length) throw new Error('The flow uses two agents.')
    return probeApp(approved, ['claude', 'codex'], checkFlow)
  }
  if (mode && mode !== '--fork' && mode !== '--answers' && mode !== '--stop')
    throw new Error('Unknown mode')
  const cases = (Object.keys(probes) as Probe[]).filter(
    (kind) => probe === undefined || probe === kind,
  )
  if (args.length > (mode === '--answers' ? 2 : 1) || !cases.length)
    throw new Error('Unknown probe')
  const selected = (Object.keys(approved) as Approved[]).filter(
    (agent) => target === undefined || target === agent,
  )
  if (!selected.length) throw new Error('Unknown agent')
  for (const agent of selected) {
    if (mode === '--stop') await probeApp(approved, [agent], checkStop)
    else if (mode !== '--answers') await smoke(agent, mode === '--fork')
    else {
      for (const kind of cases) await smoke(agent, false, kind)
    }
  }
}

main().catch(() => {
  console.error('Could not complete the agent smoke check.')
  process.exitCode = 1
})
