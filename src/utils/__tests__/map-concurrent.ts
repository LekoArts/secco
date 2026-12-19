import { mapConcurrent } from '../map-concurrent'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('mapConcurrent', () => {
  it('keeps the input order and limits calls in flight', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const result = await mapConcurrent([30, 10, 20, 0, 5], 2, async (ms) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setTimeout(resolve, ms))
      inFlight--
      return ms * 2
    })

    expect(result).toEqual([60, 20, 40, 0, 10])
    expect(maxInFlight).toBe(2)
  })

  it('returns an empty array for no items', async () => {
    const fn = vi.fn()
    await expect(mapConcurrent([], 4, fn)).resolves.toEqual([])
    expect(fn).not.toHaveBeenCalled()
  })

  it('stops starting calls after a failure and rejects once running calls settled', async () => {
    const slow = deferred()
    const started: Array<number> = []
    let slowFinished = false

    const promise = mapConcurrent([0, 1, 2, 3], 2, async (item) => {
      started.push(item)
      if (item === 0)
        throw new Error('boom')
      await slow.promise
      slowFinished = true
    })
    const settled = vi.fn()
    promise.catch(settled)

    await new Promise(resolve => setTimeout(resolve, 10))
    expect(settled).not.toHaveBeenCalled()

    slow.resolve()
    await expect(promise).rejects.toThrow('boom')
    expect(slowFinished).toBe(true)
    expect(started).toEqual([0, 1])
  })
})
