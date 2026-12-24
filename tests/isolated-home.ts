/** Native resolution bypasses HOME overrides. Give the resolver a disposable
 * OS account directory before importing it, including for shell and Ark stubs. */
import { afterAll, vi } from 'vitest'
const fixture = vi.hoisted(() => {
  const fs = process.getBuiltinModule('fs')
  const os = process.getBuiltinModule('os')
  const { join } = process.getBuiltinModule('path')
  const home = fs.mkdtempSync(join(os.tmpdir(), 'tangent-account-'))
  return { home, os, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) }
})
vi.mock('node:os', () => ({
  ...fixture.os,
  userInfo: () => ({ homedir: fixture.home, username: 'fixture', shell: '/bin/sh' }),
}))
afterAll(fixture.cleanup)
export const syntheticHome = fixture.home
