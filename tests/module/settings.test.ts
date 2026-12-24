/** Preferences must never redirect a pinned login on migration or repair. */
import { symlinkSync, mkdtempSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, test, expect } from 'vitest'
import { loadSettings, saveSettings, editSettings, readSettings } from '../../src/runner/settings'

const root = mkdtempSync(join(tmpdir(), 'tangent-prefs-'))
const file = join(root, 'agents.json')
afterAll(() => rmSync(root, { recursive: true, force: true }))
afterEach(() => {
  for (const f of readdirSync(root)) rmSync(join(root, f))
})

test('missing and legacy settings migrate omitted logins to Native and retain every named pin', () => {
  const native = { login: { kind: 'native' } }
  expect(loadSettings(root)).toEqual({
    version: 2,
    lastUsed: ['claude'],
    choices: { claude: native, codex: native, agy: native },
  })
  const original = JSON.stringify({ lastUsed: ['agy', 'codex'], profiles: { codex: 'work' } })
  writeFileSync(file, original)
  const before = readSettings(root)
  expect(before.migrated).toEqual(['claude', 'agy'])
  const saved = loadSettings(root)
  expect(saved.choices.codex).toEqual({ login: { kind: 'ark-named', name: 'work' } })
  expect(readFileSync(file, 'utf8')).toBe(original)
  saveSettings(root, { ...saved, lastUsed: ['claude'] })
  const changed = { ...saved.choices, claude: { ...native, modelId: 'default' } }
  expect(editSettings(root, { previous: saved.choices, choices: changed })).toMatchObject({
    lastUsed: ['claude'],
    choices: changed,
  })
  expect(() => editSettings(root, { previous: saved.choices, choices: saved.choices })).toThrow(
    /Reload/,
  )
  expect(readSettings(root).migrated).toBeUndefined()
})

test('invalid, oversized and future settings block launch and require explicit repair with backup', () => {
  const saved = loadSettings(root)
  for (const modelId of ['', ' alias', 'a\nb', 'x'.repeat(513)]) {
    writeFileSync(
      file,
      JSON.stringify({
        ...saved,
        choices: { ...saved.choices, agy: { login: { kind: 'native' }, modelId } },
      }),
    )
    expect(() => loadSettings(root)).toThrow()
  }
  writeFileSync(file, '{"version":9}')
  expect(() => editSettings(root, { repair: true })).toThrow()
  expect(readFileSync(file, 'utf8')).toBe('{"version":9}')
  writeFileSync(file, '{broken')
  expect(readSettings(root).repair).toBe(true)
  expect(editSettings(root, { repair: true })).toEqual(saved)
  const copy = readdirSync(root).find((f) => f.endsWith('.backup'))
  if (!copy) throw new Error('Missing backup')
  expect(readFileSync(join(root, copy), 'utf8')).toBe('{broken')
})

test('a missing settings target cannot silently select Native', () => {
  symlinkSync(join(root, 'missing'), file)
  expect(readSettings(root)).toMatchObject({ issue: expect.stringMatching(/Cannot read/) })
  expect(() => loadSettings(root)).toThrow()
})
