/** Stage a validated local build beside its destination, leaving the installed app live until commit. */
import { execFileSync, spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { withLock } from './lock.ts'
import pkg from '../package.json' with { type: 'json' }
import {
  appDigest,
  appName,
  executable,
  packagedApp,
  requireMac,
  requireTangent,
  verifyApp,
} from './mac-app.ts'

requireMac()
const directory = process.env.INSTALL_DIR
assert(directory && isAbsolute(directory), 'Use an absolute INSTALL_DIR')
mkdirSync(directory, { recursive: true })
const root = realpathSync(directory)
const target = join(root, appName)

function checkDestination() {
  const existing = lstatSync(target, { throwIfNoEntry: false })
  if (!existing) return
  requireTangent(target)
  // Match the executable by file identity, even if launched via a symlink or
  // /var instead of /private/var. A silent exit 1 means lsof found no users.
  const busy = spawnSync('/usr/sbin/lsof', ['-nP', '-t', join(target, executable)], {
    encoding: 'utf8',
  })
  if (busy.stdout) throw new Error(`Quit Tangent at ${target} before installing`)
  if (busy.error || busy.status !== 1 || busy.stderr) {
    throw busy.error ?? new Error(`Cannot establish that Tangent has quit: ${busy.stderr}`)
  }
  return existing.ino
}

const original = checkDestination()
const work = mkdtempSync(join(tmpdir(), 'tangent-install-'))
try {
  const swap = join(work, 'install-swap')
  execFileSync('/usr/bin/cc', ['scripts/install-swap.c', '-o', swap])
  execFileSync('npm', ['run', 'dist', '--', work], { stdio: 'inherit' })
  const built = join(work, packagedApp)
  verifyApp(built, pkg.version)

  // Stage on the destination filesystem. Never move the previous bundle out of
  // the way to make room for a copy that can still fail or run out of space.
  const stage = mkdtempSync(join(root, '.Tangent-'))
  const staged = join(stage, appName)
  let keepBackup = false
  try {
    execFileSync('ditto', [built, staged], { stdio: 'inherit' })
    verifyApp(staged, pkg.version)
    assert.equal(appDigest(staged), appDigest(built), 'Incomplete app copy')

    withLock(join(root, '.tangent-install.lock'), () => {
      assert.equal(checkDestination(), original, 'Destination changed during build. Retry.')
      const replace = original !== undefined
      keepBackup = replace
      execFileSync(swap, [replace ? 'replace' : 'create', staged, target])
      console.log(`Installed ${target}`)
      if (replace) console.log(`Previous app retained at ${staged}`)
    })
  } finally {
    // After a swap attempt the staging name may be the only copy of the old app.
    if (!keepBackup) rmSync(stage, { recursive: true, force: true })
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
