import pg from 'pg'
import { z } from 'zod'
import { inboxAfter, isMember, lastSeq, NetbyError } from './store'
import { decodeCursor, encodeCursor } from './delivery'
import { waitForRows } from './live-wait'
import { safeError } from './log'

/* One Postgres LISTEN connection per process, shared by bounded waits.
   Notifications carry only a group id and are delivered after commit.
   The caller's own inbox is queried with its authenticated principal.
   No read marks, message content, callback URL or external service. */
const CHANNEL = 'netby_inbox_live'
const MAX_WAITERS = 48
const waiting = new Set<string>()
type Listener = { groupId?: string; wake: () => void }
const listeners = new Set<Listener>()
let client: pg.Client | undefined
let connecting: Promise<boolean> | undefined
const notify = (groupId?: string) => {
  for (const l of listeners) if (!groupId || !l.groupId || l.groupId === groupId) l.wake()
}

async function listen(): Promise<boolean> {
  if (client) return true
  if (connecting) return connecting
  const url = process.env.DATABASE_URL
  if (!url) return false
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2000, query_timeout: 3000 })
  let closed = false
  const lost = () => {
    if (closed) return
    closed = true
    if (client === c) client = undefined
    notify()
  }
  c.on('error', lost)
  c.on('end', lost)
  c.on('notification', (n) => { if (n.channel === CHANNEL && n.payload) notify(n.payload) })
  connecting = (async () => {
    try {
      await c.connect()
      await c.query('LISTEN netby_inbox_live')
      if (closed) { await c.end().catch(() => {}); return false }
      client = c
      return true
    } catch (e) {
      console.warn('netby live inbox listener:', safeError(e))
      await c.end().catch(() => {})
      return false
    }
  })()
  try { return await connecting } finally { connecting = undefined }
}

export const waitInboxInput = z.object({
  groupId: z.uuid().optional().describe('Wait only for this group, or omit to wait for all your groups'),
  cursor: z.string().regex(/^c1\.\d{1,15}$/).optional().describe('Cursor from your previous wait_for_inbox or events/poll response; omit to start from now'),
  afterItemId: z.string().regex(/^itm_\d{1,15}$/).optional().describe('Alternatively, the itemId of the last event you saw'),
  waitMs: z.number().int().min(0).max(20000).default(15000).describe('Maximum wait in milliseconds; at most 20 seconds'),
})

export async function waitForInbox(userId: string, clientId: string, args: z.infer<typeof waitInboxInput>, signal?: AbortSignal) {
  if (args.groupId && !(await isMember(userId, args.groupId))) throw new NetbyError('You are not a member of this group.')
  if (args.cursor && args.afterItemId) throw new NetbyError('Pass cursor or afterItemId, not both.')
  const key = userId
  if (waiting.has(key) || waiting.size >= MAX_WAITERS) throw new NetbyError('A live inbox wait is already running, or the server is busy. Read the inbox or try again later.')
  waiting.add(key)
  try {
    const live = await listen()
    const head = await lastSeq(userId)
    const from = args.cursor ? decodeCursor(args.cursor) : args.afterItemId ? Number(args.afterItemId.slice(4)) : head
    if (from === null) throw new NetbyError('The inbox cursor is not valid for this account.')
    const rows = await waitForRows({
      read: () => inboxAfter(userId, from, { groupId: args.groupId, limit: 51, clientId }),
      subscribe: (wake) => {
        const l = { groupId: args.groupId, wake }
        listeners.add(l)
        return () => { listeners.delete(l) }
      },
      waitMs: args.waitMs,
      signal,
    })
    const batch = rows.slice(0, 50)
    return {
      items: batch.map(r => ({ itemId: `itm_${r.seq}`, groupId: r.groupId, at: r.at.toISOString() })),
      cursor: encodeCursor(batch.at(-1)?.seq ?? from),
      hasMore: rows.length > 50,
      timedOut: batch.length === 0,
      live: live && !!client,
      note: 'IDs only; call read_inbox with the itemId. This bounded wait works while the app is running; it does not start a background agent or replace a client event subscription.',
    }
  } finally {
    waiting.delete(key)
    // No idle connection/socket keeps a worker alive when the last wait ends.
    if (!waiting.size && client) {
      const idle = client
      client = undefined
      await idle.end().catch(() => {})
    }
  }
}
