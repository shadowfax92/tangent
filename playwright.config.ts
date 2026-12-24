/** Each test owns a temporary app profile. Run one hidden Electron instance at a time. */
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  reporter: 'list',
  timeout: 30000,
  use: { actionTimeout: 5000 },
})
