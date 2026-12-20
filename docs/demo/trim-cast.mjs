// Prepares a raw asciinema recording for svg-term-cli, which ignores idle_time_limit:
// caps pauses, drops tmux's shutdown frames, and holds the last frame for a few seconds
import { readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'

const MAX_PAUSE = 1.2
const HOLD_LAST_FRAME = 4

const [src, dst] = process.argv.slice(2)
const [headerLine, ...eventLines] = readFileSync(src, 'utf8').trim().split('\n')
const header = JSON.parse(headerLine)
const events = eventLines.map(line => JSON.parse(line))

const end = events.findIndex(([, , data]) => data.includes('[server exited]') || data.includes('\x1B[?1049l'))
const kept = end === -1
  ? events
  : events.slice(0, end)

let time = 0
let previous = 0
const out = kept.map(([timestamp, type, data]) => {
  time += Math.min(timestamp - previous, MAX_PAUSE)
  previous = timestamp
  return [
    Number(time.toFixed(3)),
    type,
    data,
  ]
})
out.push([
  Number((time + HOLD_LAST_FRAME).toFixed(3)),
  'o',
  '',
])

delete header.idle_time_limit
writeFileSync(dst, `${[header, ...out].map(line => JSON.stringify(line)).join('\n')}\n`)
