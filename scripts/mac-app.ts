/** Both installation and distribution validate the real unpacked Electron bundle at each copy boundary. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, lstatSync, readFileSync, readlinkSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export const appName = 'Tangent.app'
export const packagedApp = join('Tangent-darwin-arm64', appName)
export const executable = 'Contents/MacOS/Tangent'

export function requireMac() {
  assert(
    process.platform === 'darwin' && process.arch === 'arm64',
    'Use arm64 Node on Apple Silicon',
  )
}

export function requireTangent(app: string) {
  assert(lstatSync(app).isDirectory(), `Refusing to replace a file or symlink at ${app}`)
  const plist = JSON.parse(
    execFileSync('plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist')], {
      encoding: 'utf8',
    }),
  )
  assert.equal(plist.CFBundleIdentifier, 'local.tangent.app', `Unexpected bundle at ${app}`)
  assert.equal(plist.CFBundleExecutable, 'Tangent')
  return plist
}

export function verifyApp(app: string, version: string) {
  const plist = requireTangent(app)
  assert.equal(plist.CFBundleShortVersionString, version)
  assert.equal(plist.CFBundleVersion, version)
  const binary = join(app, executable)
  accessSync(binary, constants.X_OK)
  assert.equal(execFileSync('lipo', ['-archs', binary], { encoding: 'utf8' }).trim(), 'arm64')
  const runtime = join(app, 'Contents/Resources/app')
  const pkg = JSON.parse(readFileSync(join(runtime, 'package.json'), 'utf8'))
  assert.equal(pkg.version, version)
  assert.equal(pkg.main, 'main.cjs')
  for (const file of [
    'main.cjs',
    'bridge/preload.cjs',
    'renderer/index.html',
    'preamble.md',
    'catppuccin-LICENSE',
    'kepano-LICENSE',
    'nordtheme-LICENSE',
    'geist-LICENSE',
    'geist-mono-LICENSE',
    'node_modules/acpx/package.json',
    'node_modules/@agentclientprotocol/claude-agent-acp/package.json',
    'node_modules/@agentclientprotocol/codex-acp/package.json',
  ]) {
    assert(lstatSync(join(runtime, file)).size > 0, `Empty runtime file: ${file}`)
  }
  // Fake-agent Playwright runs never execute the optional platform SDKs.
  for (const tool of [
    '@anthropic-ai/claude-agent-sdk-darwin-arm64/claude',
    '@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex',
  ]) {
    accessSync(join(runtime, 'node_modules', tool), constants.X_OK)
  }
  console.log(`Verified Tangent ${version} arm64 bundle, runtime and notices at ${app}`)
}

// Disk images and ditto may change timestamps and ownership. Compare the loadable tree,
// including symlink targets and executable bits, without following framework symlinks.
export function appDigest(app: string) {
  const hash = createHash('sha256')
  function visit(relative: string) {
    const path = join(app, relative)
    const stat = lstatSync(path)
    hash.update(JSON.stringify([relative, stat.mode & 0o111]))
    if (stat.isDirectory()) {
      hash.update('directory')
      for (const name of readdirSync(path).sort()) visit(join(relative, name))
    } else if (stat.isSymbolicLink()) {
      hash.update(JSON.stringify(readlinkSync(path)))
    } else {
      assert(stat.isFile(), `Unexpected bundle entry: ${path}`)
      hash.update(`file:${stat.size}:`)
      hash.update(readFileSync(path))
    }
  }
  visit('')
  return hash.digest('hex')
}
