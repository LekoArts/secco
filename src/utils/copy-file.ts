import { copyFile, mkdir } from 'node:fs/promises'
import { dirname } from 'pathe'

/**
 * Returns a function that copies one file and creates its target directory if needed. Each target directory is created once and then remembered, so copying thousands of files doesn't repeat the same checks for every file (which `fs-extra`'s `copy` does).
 *
 * A failed copy forgets its target directory, so a retry creates it again (e.g. after the destination's `node_modules` was reinstalled).
 */
export function createFileCopier() {
  const createdDirs = new Map<string, Promise<unknown>>()

  function ensureDir(dir: string) {
    let created = createdDirs.get(dir)
    if (!created) {
      created = mkdir(dir, { recursive: true })
      createdDirs.set(dir, created)
    }
    return created
  }

  return async (oldPath: string, newPath: string) => {
    const dir = dirname(newPath)
    try {
      await ensureDir(dir)
      await copyFile(oldPath, newPath)
    }
    catch (e) {
      createdDirs.delete(dir)
      throw e
    }
  }
}
