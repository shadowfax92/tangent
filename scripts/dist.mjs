/** Package only the bundled runtime, keeping the worktree, task link and developer tools out. */
import { packager } from '@electron/packager'
import { copyFileSync, cpSync, existsSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import pkg from '../package.json' with { type: 'json' }
import lock from '../package-lock.json' with { type: 'json' }

const { name, productName, version, devDependencies } = pkg
writeFileSync(
  'build/package.json',
  JSON.stringify({ name, productName, version, main: 'main.cjs' }),
)
for (const family of ['geist', 'geist-mono']) {
  copyFileSync(`node_modules/@fontsource-variable/${family}/LICENSE`, `build/${family}-LICENSE`)
}
for (const palette of ['catppuccin', 'kepano', 'nordtheme']) {
  copyFileSync(`assets/themes/${palette}.txt`, `build/${palette}-LICENSE`)
}
const [folder] = await packager({
  name: productName,
  dir: 'build',
  // Install builds get their own temporary output so they never reuse or
  // overwrite a developer's dist bundle (which may itself be running).
  out: process.argv[2] ?? 'dist',
  icon: resolve('assets/tangent.icns'),
  appBundleId: 'local.tangent.app',
  electronVersion: devDependencies.electron,
  platform: 'darwin',
  arch: process.arch,
  overwrite: true,
  // Keep Electron's bundled framework byte-for-byte intact. Embedding a new
  // digest would cause Packager to invoke codesign even with osxSign omitted.
  asarIntegrityDigest: false,
  // Node launches the local adapter and its platform-specific SDK executable
  // directly. Neither can run from Electron's virtual ASAR filesystem.
  asar: false,
  prune: false,
  afterCopy: [
    async ({ buildPath: destination }) => {
      // Copy only installed production entries, preserving nested SDK versions.
      // The lock also lists optional native packages for other platforms.
      for (const [path, entry] of Object.entries(lock.packages)) {
        if (!path || entry.dev || !existsSync(path)) continue
        cpSync(path, join(destination, path), {
          recursive: true,
          filter: (source) => basename(source) !== 'node_modules',
        })
      }
    },
  ],
})
console.log(resolve(folder, 'Tangent.app'))
