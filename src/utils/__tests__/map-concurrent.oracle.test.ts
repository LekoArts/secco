import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import fc from 'fast-check'
import { mapConcurrent } from '../map-concurrent'

interface Task {
  /** Microtask turns the task waits before settling */
  ticks: number
  fails: boolean
}

interface History {
  tasks: Array<Task>
  limit: number
}

interface Expected {
  ok: boolean
  values: Array<string> | undefined
  failingTasks: Array<string>
  maxInFlight: number
  inFlightAtSettle: number
  startedAfterSettle: number
}

const history: fc.Arbitrary<History> = fc.record({
  tasks: fc.array(fc.record({
    ticks: fc.nat(6),
    fails: fc.integer({ min: 0, max: 9 }).map(n => n === 0),
  }), { maxLength: 12 }),
  limit: fc.integer({ min: 1, max: 6 }),
})

async function wait(ticks: number) {
  for (let i = 0; i < ticks; i++)
    await Promise.resolve()
}

function model({ tasks, limit }: History): Expected {
  const ok = tasks.every(task => !task.fails)
  return {
    ok,
    values: ok
      ? tasks.map((_, index) => `value ${index}`)
      : undefined,
    failingTasks: tasks.flatMap((task, index) => task.fails
      ? [`task ${index} failed`]
      : []),
    maxInFlight: Math.min(limit, tasks.length),
    inFlightAtSettle: 0,
    startedAfterSettle: 0,
  }
}

async function drive({ tasks, limit }: History, observe: (checkpoint: string, value: unknown) => void) {
  let inFlight = 0
  let maxInFlight = 0
  let settled = false
  let startedAfterSettle = 0

  try {
    const values = await mapConcurrent(tasks, limit, async (task, index) => {
      if (settled)
        startedAfterSettle++
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        await wait(task.ticks)
        if (task.fails)
          throw new Error(`task ${index} failed`)
        return `value ${index}`
      }
      finally {
        inFlight--
      }
    })
    observe('inFlightAtSettle', inFlight)
    observe('result', { ok: true, values })
  }
  catch (error) {
    observe('inFlightAtSettle', inFlight)
    observe('result', { ok: false, error: (error as Error).message })
  }
  settled = true
  // Give stray workers time to start more calls, so they would be counted
  await wait(100)
  observe('maxInFlight', maxInFlight)
  observe('startedAfterSettle', startedAfterSettle)
}

function observationOf(observations: ReadonlyArray<Observation>, checkpoint: string) {
  return observations.findLast(observation => observation.checkpoint === checkpoint)?.value
}

const law = 'bounded, ordered, fail-fast'

oracleProperty<History, Expected>({
  id: 'map-concurrent.bounded-ordered-fail-fast',
  law: {
    statement: 'mapConcurrent runs min(limit, items) calls side by side and never more, resolves with the results in input order when every call succeeds, rejects with the error of one of the failing calls otherwise, and settles only once no call is running anymore (and none starts afterwards), so a cleanup after it never overlaps with a call.',
    authority: 'src/utils/map-concurrent.ts; publishPackagesAndInstall zips the results with the package names and restores the temporary .npmrc files right after it settles',
    limits: 'Task latencies are microtask turns. Which failure wins a race is not specified.',
  },
  owns: ['src/utils/map-concurrent.ts#mapConcurrent'],
  histories: {
    arbitrary: history,
    runs: 300,
    fixedSeeds: [1, 2],
  },
  model,
  driver: drive,
  check: (_history, observations, expected): Verdict => {
    const result = observationOf(observations, 'result') as { ok: boolean, values?: Array<string>, error?: string }
    return differs('resolved', law, result.ok, expected.ok)
      ?? differs('results', law, result.values, expected.values)
      ?? (result.ok || expected.failingTasks.includes(result.error!)
        ? undefined
        : differs('rejection reason', law, result.error, expected.failingTasks))
      ?? differs('calls in flight', law, observationOf(observations, 'maxInFlight'), expected.maxInFlight)
      ?? differs('calls running when it settled', law, observationOf(observations, 'inFlightAtSettle'), expected.inFlightAtSettle)
      ?? differs('calls started after it settled', law, observationOf(observations, 'startedAfterSettle'), expected.startedAfterSettle)
      ?? pass
  },
})
