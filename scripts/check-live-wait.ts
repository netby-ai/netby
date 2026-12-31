import assert from 'node:assert/strict'
import { waitForRows } from '../src/lib/netby/live-wait.ts'

let wake: (() => void) | undefined
let disposed = 0
const subscribe = (cb: () => void) => {
  wake = cb
  return () => { wake = undefined; disposed++ }
}
const rows: number[] = []
let reads = 0
const p = waitForRows({ read: async () => { reads++; return [...rows] }, subscribe, waitMs: 1000 })
setTimeout(() => { rows.push(1); wake?.() }, 15)
assert.deepEqual(await p, [1])
assert.equal(reads, 2)
assert.equal(disposed, 1)

// A notification during the first DB query is not lost.
let raceReads = 0
assert.deepEqual(await waitForRows({
  subscribe, waitMs: 500,
  read: async () => {
    if (++raceReads === 1) { wake?.(); return [] }
    return [2]
  },
}), [2])
assert.equal(raceReads, 2)

// A lost notification still returns new persisted rows at timeout.
rows.length = 0
setTimeout(() => rows.push(3), 15)
assert.deepEqual(await waitForRows({ subscribe, read: async () => [...rows], waitMs: 40 }), [3])

// Timeout/abort clean up the listener.
assert.deepEqual(await waitForRows({ subscribe, read: async () => [], waitMs: 10 }), [])
const abort = new AbortController()
const a = waitForRows({ subscribe, read: async () => [], waitMs: 1000, signal: abort.signal })
abort.abort()
assert.deepEqual(await a, [])
assert.equal(disposed, 5)
console.log('live wait: five checks passed')
