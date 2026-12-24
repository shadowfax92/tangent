/** Create the shareable disk image and compare its read-only mount with the tested app. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appDigest, appName, verifyApp } from './mac-app.ts'

// The commit and version must stay paired across the build, image and tag.
export type Release = { version: string; revision: string }

export function createImage(source: string, output: string, { version, revision }: Release) {
  const app = join(source, appName)
  const image = `Tangent-${version}-mac-arm64.dmg`
  const path = join(output, image)
  const digest = appDigest(app)
  symlinkSync('/Applications', join(source, 'Applications'))
  execFileSync(
    'hdiutil',
    [
      'create',
      '-volname',
      `Tangent ${version}`,
      '-fs',
      'HFS+',
      '-format',
      'UDZO',
      '-srcfolder',
      source,
      path,
    ],
    { stdio: 'inherit' },
  )
  execFileSync('hdiutil', ['verify', path], { stdio: 'inherit' })

  // Keep the mount outside recursive staging cleanup. Even a failed detach must
  // never let cleanup walk a mounted filesystem.
  const mount = mkdtempSync(join(tmpdir(), 'tangent-volume-'))
  try {
    execFileSync(
      'hdiutil',
      ['attach', path, '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount],
      { stdio: 'inherit' },
    )
    try {
      assert.equal(readlinkSync(join(mount, 'Applications')), '/Applications')
      const mounted = join(mount, appName)
      verifyApp(mounted, version)
      assert.equal(appDigest(mounted), digest, 'The DMG does not contain the tested app')
    } finally {
      execFileSync('hdiutil', ['detach', mount], { stdio: 'inherit' })
    }
  } finally {
    rmdirSync(mount)
  }

  renameSync(app, join(output, appName))
  const metadata = {
    version,
    revision,
    platform: 'darwin',
    arch: 'arm64',
    image,
    appTreeSha256: digest,
  }
  writeFileSync(join(output, 'release.json'), `${JSON.stringify(metadata, null, 2)}\n`)
  const sums = execFileSync('shasum', ['-a', '256', image, 'release.json'], { cwd: output })
  writeFileSync(join(output, 'SHA256SUMS'), sums)
  execFileSync('shasum', ['-a', '256', '-c', 'SHA256SUMS'], { cwd: output, stdio: 'inherit' })
}
