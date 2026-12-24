/** The board store copies imports into assets before any document can reference them. */
import { createHash, randomUUID } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
} from 'node:fs'
import { basename, extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { lookup } from 'mime-types'
import type { FileRef } from '../board-document'

/** Only main and the preload know native paths. Screenshots often have no backing file. */
export type ImportSource = string | { name: string; mediaType: string; bytes: Uint8Array }

function assets(directory: string) {
  const dir = join(directory, 'assets')
  if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir)
  if (!lstatSync(dir).isDirectory()) throw new Error('Expected a board assets directory.')
  return dir
}

function regular(path: string) {
  if (!lstatSync(path).isFile()) throw new Error('Expected a regular file.')
  return path
}

// References can come from hand-edited boards. Refuse links at both levels and
// never interpret a display name as a path for Quick Look, Finder or Open.
export function assetPath(directory: string, path: string) {
  const name = basename(path)
  if (path !== `assets/${name}` || !name || name === '..' || name === '.')
    throw new Error('Expected a file in board assets.')
  return regular(join(assets(directory), name))
}

export async function importAsset(
  directory: string,
  source: ImportSource,
  imagesOnly: boolean,
): Promise<FileRef | undefined> {
  const name = typeof source === 'string' ? basename(source) : source.name
  const extension = extname(name)
  const mediaType =
    (extension && lookup(extension)) ||
    (typeof source !== 'string' && source.mediaType) ||
    'application/octet-stream'
  if (imagesOnly && !mediaType.startsWith('image/')) return

  const dir = assets(directory)
  const temp = join(dir, `.${randomUUID()}.tmp`)
  const hash = createHash('sha256')
  // Hash the very bytes we copy, in a single pass. A large Finder drop does
  // not have to fit in an IPC message or in the main process heap.
  const input = typeof source === 'string' ? createReadStream(regular(source)) : [source.bytes]
  try {
    await pipeline(
      input,
      async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          hash.update(chunk)
          yield chunk
        }
      },
      createWriteStream(temp, { flags: 'wx' }),
    )
    const digest = hash.digest('hex')
    const filename = digest + extension
    const destination = join(dir, filename)
    // Publish a complete file in one operation. Keep a second extension as a
    // hard link so native apps get the right suffix without another byte copy.
    if (lstatSync(destination, { throwIfNoEntry: false })) regular(destination)
    else {
      const twin = readdirSync(dir).find(
        (entry) => entry === digest || entry.startsWith(`${digest}.`),
      )
      linkSync(twin ? regular(join(dir, twin)) : temp, destination)
    }
    return { path: `assets/${filename}`, name, mediaType }
  } finally {
    rmSync(temp, { force: true })
  }
}
