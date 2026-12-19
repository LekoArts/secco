import { dirname, normalize } from 'pathe'

interface PackageMatch {
  packageName: string
  /** The path as it is stored in `packageNamesToFilePath` */
  packagePath: string
}

function withoutTrailingSlash(path: string) {
  return path.length > 1 && path.endsWith('/')
    ? path.slice(0, -1)
    : path
}

/**
 * Returns a function that finds the source package a file belongs to: the package whose directory is the closest ancestor of the file (or the file path itself).
 *
 * The lookup walks up the file's directories, so its cost depends on the path depth and not on the number of packages.
 */
export function createPackageMatcher(packageNamesToFilePath: Map<string, string>) {
  const packageByPath = new Map<string, PackageMatch>()

  for (const [packageName, packagePath] of packageNamesToFilePath) {
    const key = withoutTrailingSlash(normalize(packagePath))
    // Keep the first package registered for a path, like the order of the map
    if (!packageByPath.has(key))
      packageByPath.set(key, { packageName, packagePath })
  }

  return (file: string): PackageMatch | undefined => {
    let dir = withoutTrailingSlash(normalize(file))

    while (true) {
      const match = packageByPath.get(dir)
      if (match)
        return match

      const parent = dirname(dir)
      if (parent === dir)
        return undefined
      dir = parent
    }
  }
}
