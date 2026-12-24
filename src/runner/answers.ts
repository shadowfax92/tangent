/** Convert the agent's output folder to a checked, portable answer before main
 * publishes anything. Only board-owned file references cross into the renderer. */
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, sep } from 'node:path'
import { z } from 'zod'
import { type Answer, type AnswerBlock, contentOf, type FileRef } from '../board-document'
import { maxBlocks } from '../board-document/answerParts'
import { importAsset } from '../board-store/assets'

const maxBytes = 25 * 1024 * 1024
const manifest = 'answer.json'
const part = z.strictObject({
  id: z.string().min(1),
  parent: z.string().min(1).optional(),
  title: z.string().optional(),
  text: z.string(),
  files: z.array(z.string().min(1)).optional(),
})
const schema = z.strictObject({ blocks: z.array(part).min(1).max(maxBlocks) })

function parseManifest(bytes: Buffer) {
  let json: unknown
  try {
    json = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new Error('answer.json is not valid JSON.')
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    if (issue?.code === 'too_big') throw new Error(`answer.json exceeds ${maxBlocks} blocks.`)
    throw new Error(`Invalid answer.json at ${issue?.path.join('.') || 'root'}: ${issue?.message}`)
  }
  const seen = new Set<string>()
  for (const { id, parent } of parsed.data.blocks) {
    if (seen.has(id)) throw new Error(`Duplicate block id “${id}” in answer.json.`)
    if (parent !== undefined && !seen.has(parent))
      throw new Error(`Parent “${parent}” must name an earlier block in answer.json.`)
    seen.add(id)
  }
  return parsed.data.blocks
}

// Resolve against the original run directory, never against the agent's cwd.
// Check the opened descriptor and read only those bytes. Passing a path on to
// the store would reopen it after validation, possibly following a changed link.
async function readOutput(root: string, name: string) {
  if (isAbsolute(name) || name.split(/[\\/]/).includes('..') || name.includes('\0'))
    throw new Error(`Invalid output path “${name}”. Use a relative path without "..".`)
  const path = await realpath(join(root, name))
  if (!path.startsWith(root + sep)) throw new Error(`“${name}” leads outside the output folder.`)
  if (name !== manifest && path === join(root, manifest))
    throw new Error('answer.json cannot attach itself.')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error(`“${name}” is not a regular file.`)
    if (stat.size > maxBytes) throw new Error(`“${name}” exceeds 25 MB.`)
    // O_NOFOLLOW protects the final name. Recheck the ancestors and inode
    // too, in case a nested directory changed between realpath and open.
    const checked = await lstat(path)
    if (stat.dev !== checked.dev || stat.ino !== checked.ino || (await realpath(path)) !== path)
      throw new Error(`“${name}” changed while opening.`)
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) throw new Error(`“${name}” changed while reading.`)
      offset += bytesRead
    }
    return bytes
  } finally {
    await file.close()
  }
}

function problem(error: unknown, name: string) {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return `Missing file “${name}”.`
  if (error instanceof Error && !('code' in error)) return error.message
  return `Cannot read “${name}”.`
}

export async function readAnswer(directory: string, runId: string, text: string): Promise<Answer> {
  const root = join(await realpath(directory), 'runs', runId, 'out')
  const imported = new Map<string, FileRef>()
  let warning: string | undefined
  // The board can be closed or switched during import. Use the board store's
  // directory-based import, pinned to the launch snapshot, even for recovery.
  async function attach(name: string) {
    const cached = imported.get(name)
    if (cached) return cached
    if (name === manifest) throw new Error('answer.json cannot attach itself.')
    const bytes = await readOutput(root, name)
    const ref = await importAsset(directory, { name: basename(name), mediaType: '', bytes }, false)
    if (!ref) throw new Error(`Cannot import “${name}”.`)
    imported.set(name, ref)
    return ref
  }

  const files: FileRef[] = []
  try {
    // The agent could have replaced out/ itself. Refuse a redirected root
    // before inspecting either the manifest or a plain reply's attachments.
    if (
      !(await lstat(directory)).isDirectory() ||
      (await realpath(root)) !== root ||
      !(await lstat(root)).isDirectory()
    )
      throw new Error('Invalid output folder.')
    const entries = await readdir(root, { withFileTypes: true })
    if (entries.some((entry) => entry.name === manifest)) {
      let current = manifest
      try {
        const parts = parseManifest(await readOutput(root, manifest))
        const blocks: AnswerBlock[] = []
        // Manifest order breaks sibling ties. Resolve local ids to earlier
        // array indexes while visiting each subtree before the next sibling.
        async function visit(parentId?: string, parent?: number) {
          for (const part of parts) {
            if (part.parent !== parentId) continue
            const refs: FileRef[] = []
            for (const name of part.files ?? []) {
              current = name
              refs.push(await attach(name))
            }
            const content =
              part.title === undefined
                ? contentOf(part.text)
                : { title: part.title, text: part.text }
            const index =
              blocks.push({
                ...content,
                files: refs,
                ...(parent === undefined ? {} : { parent }),
              }) - 1
            await visit(part.id, index)
          }
        }
        await visit()
        return { text, blocks }
      } catch (error) {
        warning = problem(error, current)
      }
    }

    // A broken manifest says nothing about which other files are usable.
    // Sweep the whole folder, including nested files, without recursing into links.
    async function collect(folder: string, children: typeof entries) {
      for (const entry of children) {
        const name = join(folder, entry.name)
        if (name === manifest) continue
        try {
          if (entry.isDirectory()) {
            const path = join(root, name)
            if ((await realpath(path)) !== path) throw new Error(`Invalid folder “${name}”.`)
            await collect(name, await readdir(path, { withFileTypes: true }))
          } else files.push(await attach(name))
        } catch (error) {
          warning ??= problem(error, name)
        }
      }
    }
    await collect('', entries)
  } catch {
    warning = 'Cannot read the output folder.'
  }
  if (!files.length && !warning) return { text }
  return { text, ...(warning ? { warning } : {}), blocks: [{ ...contentOf(text), files }] }
}
