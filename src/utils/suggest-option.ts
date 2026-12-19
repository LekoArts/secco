const UNKNOWN_ARGUMENTS_PREFIX = /^Unknown arguments?: /

/**
 * Extract the argument names from yargs' "Unknown argument(s): a, b" validation message.
 * yargs lists both `scan-onc` and its camelCase twin `scanOnc`, so names are kebab-cased and deduplicated.
 */
export function getUnknownArguments(message: string): Array<string> {
  if (!UNKNOWN_ARGUMENTS_PREFIX.test(message))
    return []
  const names = message
    .replace(UNKNOWN_ARGUMENTS_PREFIX, '')
    .split(', ')
    .filter(Boolean)
    .map(name => name.replace(/(?<=.)[A-Z]/g, char => `-${char.toLowerCase()}`))
  return [
    ...new Set(names),
  ]
}

function levenshtein(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1]
        ? 0
        : 1))
    }
    previous = current
  }
  return previous[b.length]
}

/**
 * Suggest the closest known long option (formatted as --name) for a mistyped one, if it is close enough
 */
export function suggestOption(unknown: string, knownOptions: Array<string>): string | undefined {
  let best: string | undefined
  let bestDistance = Infinity
  for (const option of knownOptions) {
    if (option.length < 2)
      continue
    const distance = option.startsWith(unknown)
      ? 0
      : levenshtein(unknown, option)
    if (distance < bestDistance) {
      best = option
      bestDistance = distance
    }
  }
  return best !== undefined && bestDistance <= 2
    ? `--${best}`
    : undefined
}
