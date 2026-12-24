/** Keep version preparation separate from packaging so retries always name a reviewed commit. */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { withLock } from './lock.ts'
import { createImage, type Release } from './dmg.ts'
import { appName, executable, packagedApp, requireMac, verifyApp } from './mac-app.ts'

function git(...args: string[]) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

function requireClean() {
  if (git('status', '--porcelain', '--untracked-files=normal')) {
    throw new Error('Start with a clean Git checkout, including untracked files')
  }
}

requireClean()
if (process.argv[2] === 'bump') {
  const bump = process.env.BUMP || 'patch'
  if (!['patch', 'minor', 'major'].includes(bump)) throw new Error('Use patch, minor or major')
  execFileSync('npm', ['version', bump, '--no-git-tag-version', '--ignore-scripts'], {
    stdio: 'inherit',
  })
}

// Stable releases use the same numeric triplet in npm, Info.plist and the image name.
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
function requireIncrease(version: string, previous: string) {
  if (
    !stable.test(version) ||
    !stable.test(previous) ||
    version.localeCompare(previous, 'en', { numeric: true }) <= 0
  ) {
    throw new Error(`Expected a stable version greater than ${previous}, got ${version}`)
  }
}

function checkTags(version: string) {
  for (const tag of git('tag', '--list').split('\n')) {
    const previous = tag.replace(/^v/, '')
    if (stable.test(previous)) requireIncrease(version, previous)
  }
}

function requireAvailable(root: string, version: string) {
  checkTags(version)
  if (readdirSync(root).some((name) => name.startsWith(`v${version}-`))) {
    throw new Error(`Release v${version} already exists in ${root}`)
  }
}

// A Git archive excludes ignored build output, installed tools, and the task symlink.
// Source and packaged tests run from this same snapshot, even if the caller edits files later.
function build(stage: string, release: Release) {
  const { version, revision } = release
  const cwd = join(stage, 'source')
  const archive = join(stage, 'source.tar')
  mkdirSync(cwd)
  git('archive', '--format=tar', '-o', archive, revision)
  execFileSync('tar', ['-xf', archive], { cwd })
  const env = { ...process.env }
  delete env.TANGENT_EXECUTABLE
  const run = (command: string, ...args: string[]) =>
    execFileSync(command, args, { cwd, env, stdio: 'inherit' })
  run('npm', 'ci', '--include=dev', '--include=optional', '--no-audit', '--no-fund')
  run('npm', 'run', 'check')
  run('npm', 'run', 'dist')

  const volume = join(stage, 'volume')
  mkdirSync(volume)
  const app = join(volume, appName)
  renameSync(join(cwd, 'dist', packagedApp), app)
  verifyApp(app, version)
  env.TANGENT_EXECUTABLE = join(app, executable)
  run('node_modules/.bin/playwright', 'test')
  const output = join(stage, 'output')
  mkdirSync(output)
  createImage(volume, output, release)
  return output
}

// Serialize the last version check and tag creation across worktrees. The local
// tag reserves the version even when the operator picks a different output root.
function finish(root: string, output: string, { revision, version }: Release) {
  const lock = join(git('rev-parse', '--git-common-dir'), 'tangent-release.lock')
  withLock(lock, () => {
    requireClean()
    if (git('rev-parse', 'HEAD') !== revision) throw new Error('HEAD changed during release')
    requireAvailable(root, version)
    const target = join(root, `v${version}-${revision}`)
    renameSync(output, target)
    try {
      git('tag', '--no-sign', `v${version}`, revision)
    } catch (error) {
      // If Git refuses the tag, return our unshipped files to staging for cleanup.
      renameSync(target, output)
      throw error
    }
    console.log(`Local release v${version} at ${target}`)
  })
}

if (process.argv[2] === 'release') {
  const revision = git('rev-parse', 'HEAD')
  if (process.env.REV !== revision)
    throw new Error(`Specify the exact clean HEAD with REV=${revision}`)
  const version: string = JSON.parse(git('show', `${revision}:package.json`)).version
  const lock = JSON.parse(git('show', `${revision}:package-lock.json`))
  if (lock.version !== version || lock.packages[''].version !== version) {
    throw new Error('The package and both lockfile versions must agree')
  }
  requireIncrease(version, JSON.parse(git('show', `${revision}^:package.json`)).version)
  const root = resolve(process.env.RELEASE_DIR || 'dist/releases')
  mkdirSync(root, { recursive: true })
  requireAvailable(root, version)
  requireMac()
  const stage = mkdtempSync(join(root, '.tangent-'))
  try {
    const release = { version, revision }
    const output = build(stage, release)
    finish(root, output, release)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
