/** Serialize the short check-and-rename step across independent installer or release processes. */
import { mkdirSync, rmdirSync } from 'node:fs'

export function withLock(path: string, commit: () => void) {
  try {
    mkdirSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    throw new Error(
      `Operation in progress or interrupted. Check ${path} before retrying (README.md).`,
    )
  }
  try {
    commit()
  } finally {
    rmdirSync(path)
  }
}
