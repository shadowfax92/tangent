/** Bind an eligible save to this installation, board, route and observed
 * account. Only a keyed equality check leaves memory. A lost comparison
 * key or copied board simply requires fresh canvas context. */
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { named } from '../agents'
import type { Launch } from './transport'

export function saves(userData: string, launch: Launch, route: unknown) {
  const folder = join(userData, 'save-checks')
  const keyPath = join(folder, 'key')
  function proof(account: string, model: string, runId: string, id: string) {
    const { scope, agent, profile, cwd, choice } = launch
    const key = readFileSync(keyPath)
    if (key.length !== 32) throw new Error()
    const tag = (data: unknown[]) =>
      createHmac('sha256', key).update(JSON.stringify(data)).digest('hex')
    const where = [scope?.directory, scope?.boardId, runId, id]
    return {
      file: join(folder, tag(where)),
      value: tag([
        1,
        ...where,
        agent,
        route,
        profile,
        cwd,
        choice.login.kind,
        named(choice.login),
        choice.modelId,
        model,
        account,
      ]),
    }
  }
  return {
    matches(account?: string) {
      const { parent, forkFrom, scope } = launch
      if (!account || !scope || !parent || !forkFrom) return false
      try {
        const { file, value } = proof(account, parent.model, parent.runId, forkFrom)
        return readFileSync(file, 'utf8') === value
      } catch {
        return false
      }
    },
    record(id: string, model?: string, account?: string) {
      if (!launch.scope || !account || !model) return
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 })
        try {
          writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 })
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
        const { file, value } = proof(account, model, launch.scope.runId, id)
        const temp = join(folder, randomUUID())
        writeFileSync(temp, value, { flag: 'wx', mode: 0o600 })
        renameSync(temp, file)
      } catch {
        /* A comparison failure can only disable reuse, never lose an answer. */
      }
    },
  }
}
