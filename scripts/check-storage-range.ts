import assert from 'node:assert/strict'
import { consumeRange } from '../src/lib/netby/storage.ts'

const stream = (data: number[]) => new ReadableStream<Uint8Array>({
  start(c) { c.enqueue(new Uint8Array(data)); c.close() },
})
assert.deepEqual(await consumeRange(stream([1, 2, 3]), 206, 'bytes 1-3/4', 1, 3), Buffer.from([1, 2, 3]))
let cancelled = false
const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true } })
await assert.rejects(consumeRange(body, 200, undefined, 1, 3), /did not return/)
assert.equal(cancelled, true)
await assert.rejects(consumeRange(stream([1]), 206, 'bytes 1-1/4', 1, 3), /did not return/)
await assert.rejects(consumeRange(stream([1, 2]), 206, 'bytes 1-3/4', 1, 3), /incomplete/)
await assert.rejects(consumeRange(stream([1, 2, 3, 4]), 206, 'bytes 1-3/4', 1, 3), /exceeded/)
console.log('Storage range: exact, ignored, incorrect, short and overlong responses passed.')
