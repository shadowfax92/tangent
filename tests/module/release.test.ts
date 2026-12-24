/** Exercise the developer commands without changing the actual checkout, tags or Applications. */
import { execFileSync, spawn } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'

function checkout() {
  const cwd = mkdtempSync(join(tmpdir(), 'Tangent release test-'))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const env = { ...process.env }
  // A caller running through Git or make must not redirect fixture operations
  // to a real index, worktree or release directory.
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key]
  }
  env.GIT_CONFIG_GLOBAL = '/dev/null'
  for (const key of ['MAKEFLAGS', 'MFLAGS', 'MAKEOVERRIDES', 'REV', 'RELEASE_DIR', 'BUMP']) {
    delete env[key]
  }
  const run = (command: string, ...args: string[]) =>
    execFileSync(command, args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim()
  const git = (...args: string[]) => run('git', ...args)
  const commit = () => {
    git('add', '.')
    git('commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q')
  git('config', 'user.email', 'fixture@example.invalid')
  git('config', 'user.name', 'Fixture')
  git('config', 'commit.gpgSign', 'false')
  cpSync('scripts', join(cwd, 'scripts'), { recursive: true })
  for (const file of ['Makefile', 'package.json', 'package-lock.json']) {
    copyFileSync(file, join(cwd, file))
  }
  function version(value: string) {
    for (const file of ['package.json', 'package-lock.json']) {
      const target = join(cwd, file)
      const manifest = JSON.parse(readFileSync(target, 'utf8'))
      manifest.version = value
      if (manifest.packages) manifest.packages[''].version = value
      writeFileSync(target, JSON.stringify(manifest))
    }
  }
  version('0.1.9')
  commit()
  return {
    cwd,
    git,
    commit,
    version,
    make: (...args: string[]) => run('make', ...args),
    json: (file: string) => JSON.parse(readFileSync(join(cwd, file), 'utf8')),
  }
}

test('make bump prepares a patch in both manifests for review without committing or tagging', () => {
  const { make, git, json } = checkout()
  const previous = git('rev-parse', 'HEAD')
  const expected = '0.1.10'
  make('bump')
  expect(json('package.json').version).toBe(expected)
  expect(json('package-lock.json').version).toBe(expected)
  expect(json('package-lock.json').packages[''].version).toBe(expected)
  expect(git('rev-parse', 'HEAD')).toBe(previous)
  expect(git('tag')).toBe('')
})

test('a second bump or release cannot absorb uncommitted changes', () => {
  const { make, git, json } = checkout()
  make('bump', 'BUMP=minor')
  expect(() => make('bump')).toThrow(/clean/)
  expect(() => make('release', `REV=${git('rev-parse', 'HEAD')}`)).toThrow(/clean/)
  expect(json('package.json').version).toBe('0.2.0')
})

test('a release requires an explicit full HEAD and a consistent version increase', () => {
  const { cwd, make, git, commit, version, json } = checkout()
  const old = git('rev-parse', 'HEAD')
  version('0.1.8')
  const lower = commit()
  for (const rev of ['', 'HEAD', old]) {
    expect(() => make('release', `REV=${rev}`)).toThrow(/REV/)
  }
  expect(() => make('release', `REV=${lower}`)).toThrow(/greater/)
  version('0.1.10')
  const lock = json('package-lock.json')
  lock.packages[''].version = '0.1.9'
  writeFileSync(join(cwd, 'package-lock.json'), JSON.stringify(lock))
  const inconsistent = commit()
  expect(() => make('release', `REV=${inconsistent}`)).toThrow(/lockfile/)
})

test('a tag on another commit reserves its version across release directories', () => {
  const { git, commit, make, version } = checkout()
  git('tag', '--no-sign', 'v0.1.10')
  version('0.1.10')
  const revision = commit()
  expect(() => make('release', `REV=${revision}`)).toThrow(/greater than 0.1.10/)
  expect(git('rev-parse', 'v0.1.10')).toBe(git('rev-parse', 'HEAD^'))
})

test('a release leaves an occupied output untouched even without a tag', () => {
  const { make, version, commit } = checkout()
  version('0.1.10')
  const revision = commit()
  const root = mkdtempSync(join(tmpdir(), 'Tangent archive-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const destination = join(root, `v0.1.10-${revision}`)
  writeFileSync(destination, 'keep')
  expect(() => make('release', `REV=${revision}`, `RELEASE_DIR=${root}`)).toThrow(/already exists/)
  expect(readFileSync(destination, 'utf8')).toBe('keep')
})

const macTest = test.runIf(process.platform === 'darwin' && process.arch === 'arm64')

macTest('install refuses an unrelated destination before attempting a build', () => {
  const { cwd, make } = checkout()
  const target = join(cwd, 'Tangent.app')
  writeFileSync(target, 'not a bundle')
  expect(() => make('install', `INSTALL_DIR=${cwd}`)).toThrow(/Refusing to replace/)
  expect(readFileSync(target, 'utf8')).toBe('not a bundle')
})

macTest(
  'install detects the running executable under a path with spaces and leaves it running',
  async () => {
    const { cwd, make } = checkout()
    const contents = join(cwd, 'Tangent.app/Contents')
    mkdirSync(join(contents, 'MacOS'), { recursive: true })
    writeFileSync(
      join(contents, 'Info.plist'),
      JSON.stringify({
        CFBundleIdentifier: 'local.tangent.app',
        CFBundleExecutable: 'Tangent',
      }),
    )
    const binary = join(contents, 'MacOS/Tangent')
    copyFileSync('/bin/sleep', binary)
    const running = spawn(binary, ['30'])
    onTestFinished(() => {
      running.kill()
    })
    await new Promise<void>((resolve, reject) => {
      running.once('spawn', resolve)
      running.once('error', reject)
    })
    expect(() => make('install', `INSTALL_DIR=${cwd}`)).toThrow(/Quit Tangent/)
    expect(running.exitCode).toBeNull()
  },
)
