/**
 * Like `Promise.all(items.map(fn))`, but runs at most `limit` calls of `fn` at the same time. Results keep the order of `items`.
 *
 * After a call fails, no further calls are started, and the returned promise rejects with that first error once the calls that are still running have settled. So whatever runs after it (e.g. a cleanup) never overlaps with a call.
 */
export async function mapConcurrent<T, R>(items: ReadonlyArray<T>, limit: number, fn: (item: T, index: number) => Promise<R>): Promise<Array<R>> {
  const results: Array<R> = Array.from({ length: items.length })
  let next = 0
  let failure: { error: unknown } | undefined

  async function worker() {
    while (!failure && next < items.length) {
      const index = next++
      try {
        results[index] = await fn(items[index], index)
      }
      catch (error) {
        failure ??= { error }
      }
    }
  }

  const workers = Array.from({
    length: Math.min(items.length, Math.max(1, Math.floor(limit) || 1)),
  }, worker)
  await Promise.all(workers)

  if (failure)
    throw failure.error

  return results
}
