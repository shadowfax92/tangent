/** Launch the same local bundle as dist, with a disposable profile and no real agent access. */
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electron from 'electron'

const root = mkdtempSync(join(tmpdir(), 'tangent-dev-'))
const env = {
  ...process.env,
  TANGENT_HOME: join(root, 'boards'),
  TANGENT_USER_DATA: join(root, 'profile'),
  TANGENT_FAKE_AGENTS: '1',
}
console.log('Development folder', root)
if (env.TANGENT_HIDDEN === '1') {
  const { _electron } = await import('@playwright/test')
  const app = await _electron.launch({ args: ['.'], env })
  try {
    const page = await app.firstWindow()
    await page.getByRole('region', { name: 'Canvas' }).waitFor()
    const visible = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((w) => w.isVisible()),
    )
    if (visible) throw new Error('Expected a hidden window')
    console.log('Hidden development window ready', await page.title())
  } finally {
    await app.close()
  }
} else {
  const child = spawn(electron, ['.'], { stdio: 'inherit', env })
  child.on('exit', (code) => {
    process.exitCode = code ?? 1
  })
}
