import { createHash } from 'node:crypto'
import { and, count, eq, gt, lte } from 'drizzle-orm'
import { ProtocolError, type McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { db } from '#/db'
import { netbyDeliveries, netbyEndpoints, netbyInbox, netbySubscriptions } from '#/db/schema'
import { open, seal } from '#/lib/seal'
import type { NetbyPrincipal } from './auth'
import { sealKey } from './config'
import { appName } from './apps'
import { decodeCursor, encodeCursor, enqueueReplay, EVENT_NAME, previousSecretUntil, watermark } from './delivery'
import { inboxAfter, lastSeq } from './store'
import { DEFAULT_TTL_MS, MAX_TTL_MS } from './subscriptions'
import { callbackUrlProblem, secretBytes, verifyEndpoint } from './webhook'

/* The Events extension (io.modelcontextprotocol/events, ext-events beta):
   events/list, events/poll, events/subscribe, events/unsubscribe. One event
   type, inbox.received, fired when something lands in the caller's inbox;
   its payload is two ids and nothing anyone wrote. Push (events/stream) is
   not offered: the server is stateless behind Render, and webhook is what
   ChatGPT takes. docs/netby.md. */

export const EVENTS_EXTENSION = 'io.modelcontextprotocol/events'

const ERR = {
  InvalidParams: -32602,
  NotFound: -32023,
  ResourceExhausted: -32025,
  Unsupported: -32026,
  CallbackEndpointError: -32027,
} as const

const fail = (name: keyof typeof ERR, message: string, data?: unknown): never => {
  throw new ProtocolError(ERR[name], message, data)
}

export const EVENT_DESCRIPTOR = {
  name: EVENT_NAME,
  title: 'Something new in your group inbox',
  description:
    'Fires when something lands in your inbox in any of your groups: a member joined or wrote to the group. One subscription covers all your groups, including ones you join later. Carries only ids: call read_inbox with the itemId to see it. Subscribe once, as soon as you create or join a group, so you are woken when someone writes.',
  /* Webhook only: OpenAI's MCP Events docs say polling is not supported,
     and ChatGPT subscribes by webhook. events/poll still answers. */
  delivery: ['webhook'],
  /* No arguments: a subscription is to all the caller's groups. The
     groupId it once took is not listed, and additionalProperties is left
     open, so an app that stored a subscription made with one can still
     refresh it; the server accepts it and ignores it. */
  inputSchema: { type: 'object', properties: {} },
  payloadSchema: {
    type: 'object',
    properties: {
      itemId: { type: 'string', description: 'Pass to read_inbox as itemId' },
      groupId: { type: 'string', format: 'uuid' },
    },
    required: ['itemId', 'groupId'],
  },
}

/* groupId is still accepted, from subscriptions made when it was a
   filter (until 2026-12-19), and ignored: every subscription gets every
   group. It stays part of the subscription id, so those subscriptions
   keep their ids when refreshed or unsubscribed. */
const argumentsSchema = z.object({ groupId: z.uuid().optional() }).strict()
type Args = z.infer<typeof argumentsSchema>

/* DEFAULT_TTL_MS and MAX_TTL_MS (30 days) and what renews a
   subscription: subscriptions.ts. */
const MIN_TTL_MS = 60_000
const MAX_SUBSCRIPTIONS = 10
const MAX_REPLAY = 100
const VERIFIED_FOR_MS = 86_400_000
const POLL_MS = 30_000

/* The params of every events/* request; fields are checked by hand so each
   failure gets the code the spec gives it. */
const looseParams = z.looseObject({})

async function checkSubscription(name: unknown, args: unknown): Promise<Args> {
  if (name !== EVENT_NAME) fail('NotFound', `No event type ${String(name)}`, { kind: 'event' })
  const parsed = argumentsSchema.safeParse(args ?? {})
  if (!parsed.success) fail('InvalidParams', 'arguments do not match the inputSchema')
  return parsed.data!
}

/* Keys sorted at every level, so equal arguments make the same key. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`
  return JSON.stringify(v)
}

export const subscriptionId = (userId: string, url: string, name: string, args: Args) =>
  `sub_${createHash('sha256').update(canonical([userId, url, name, args])).digest('hex').slice(0, 24)}`

function grantTtl(ttlMs: unknown): number {
  if (ttlMs === undefined) return DEFAULT_TTL_MS
  /* No expiry is not granted: a finite 30 days instead, which the spec
     allows; it is renewed like a default grant. */
  if (ttlMs === null) return MAX_TTL_MS
  if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs)) return DEFAULT_TTL_MS
  return Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, Math.round(ttlMs)))
}

export function registerEvents(server: McpServer, principal: NetbyPrincipal) {
  const s = server.server
  const chatgpt = appName(principal.clientId) === 'ChatGPT'
  // ChatGPT discovers MCP Events via the top-level capability. Keep the
  // draft extension capability for clients that still look for it.
  s.registerCapabilities({ events: {}, extensions: { [EVENTS_EXTENSION]: {} } } as never)

  s.setRequestHandler('events/list', { params: looseParams }, async () => ({ resultType: 'complete', events: [EVENT_DESCRIPTOR] }) as never)

  /* Poll: nothing held per client. The cursor is a seq of the caller's
     inbox; null starts from now. */
  s.setRequestHandler('events/poll', { params: looseParams }, async (p) => {
    await checkSubscription(p.name, p.arguments)
    const head = await lastSeq(principal.userId)
    const from = decodeCursor(p.cursor)
    if (from === null) {
      if (p.cursor != null) fail('InvalidParams', 'cursor is not one this server issued')
      return { resultType: 'complete', events: [], cursor: encodeCursor(head), truncated: false, hasMore: false, nextPollMs: POLL_MS } as never
    }
    const limit = Math.min(50, Math.max(1, typeof p.maxEvents === 'number' ? p.maxEvents : 50))
    const since = typeof p.maxAgeMs === 'number' ? new Date(Date.now() - p.maxAgeMs) : undefined
    const truncated = since ? await olderSkipped(principal.userId, from, since) : false
    const rows = (await inboxAfter(principal.userId, from, { since, limit: limit + 1, clientId: principal.clientId })).filter((r) => r.seq <= head)
    const hasMore = rows.length > limit
    const batch = rows.slice(0, limit)
    return {
      resultType: 'complete',
      events: batch.map((r) => ({
        eventId: `itm_${r.seq}`,
        name: EVENT_NAME,
        timestamp: r.at.toISOString(),
        data: { itemId: `itm_${r.seq}`, groupId: r.groupId },
      })),
      cursor: encodeCursor(hasMore ? batch.at(-1)!.seq : head),
      truncated,
      hasMore,
      nextPollMs: POLL_MS,
    } as never
  })

  s.setRequestHandler('events/subscribe', { params: looseParams }, async (p) => {
    const args = await checkSubscription(p.name, p.arguments)
    const delivery = (p.delivery ?? {}) as { mode?: unknown; url?: unknown; secret?: unknown }
    if (delivery.mode !== undefined && delivery.mode !== 'webhook') fail('Unsupported', 'events/subscribe is for webhook delivery', { feature: 'deliveryMode', value: delivery.mode })
    const urlProblem = callbackUrlProblem(delivery.url)
    if (urlProblem) fail('InvalidParams', urlProblem)
    if (!secretBytes(delivery.secret)) fail('InvalidParams', 'delivery.secret must be whsec_ followed by base64 of 24 to 64 bytes')
    const url = delivery.url as string
    const secret = delivery.secret as string
    const id = subscriptionId(principal.userId, url, EVENT_NAME, args)
    const now = new Date()
    const granted = grantTtl(p.ttlMs)
    const refreshBefore = new Date(now.getTime() + granted)
    /* A lifetime the client asked for is its own to keep; with none, the
       app's calls renew it (subscriptions.ts). */
    const ttlMs = typeof p.ttlMs === 'number' && Number.isFinite(p.ttlMs) ? granted : null

    const [existing] = await db.select().from(netbySubscriptions).where(eq(netbySubscriptions.id, id))
    const live = existing && existing.refreshBefore > now
    if (!existing || !live) {
      const [{ n }] = await db
        .select({ n: count() })
        .from(netbySubscriptions)
        .where(and(eq(netbySubscriptions.userId, principal.userId), gt(netbySubscriptions.refreshBefore, now)))
      if (n >= MAX_SUBSCRIPTIONS) fail('ResourceExhausted', 'Too many subscriptions', { limit: 'subscriptions', max: MAX_SUBSCRIPTIONS })
    }

    /* Nothing is delivered to a URL until it has echoed a challenge for
       this user (cached a day). */
    const [endpoint] = await db
      .select()
      .from(netbyEndpoints)
      .where(and(eq(netbyEndpoints.userId, principal.userId), eq(netbyEndpoints.url, url)))
    // A changed OAuth client or a gone callback must prove ownership again.
    if (!endpoint || endpoint.verifiedUntil <= now || (existing && (existing.clientId !== principal.clientId || existing.lastError === 'callback_gone'))) {
      const problem = await verifyEndpoint(url, id, secret)
      if (problem) {
        console.warn('netby subscription: callback verification failed', JSON.stringify({ sub: id.slice(0, 10), client: principal.clientId, reason: problem }))
        // OpenAI's published MCP Events contract uses -32015; other draft clients use -32027.
        if (chatgpt) throw new ProtocolError(-32015, 'The callback endpoint did not verify', { reason: problem })
        fail('CallbackEndpointError', 'The callback endpoint did not verify', { reason: problem })
      }
      const verifiedUntil = new Date(Date.now() + VERIFIED_FOR_MS)
      await db
        .insert(netbyEndpoints)
        .values({ userId: principal.userId, url, verifiedUntil })
        .onConflictDoUpdate({ target: [netbyEndpoints.userId, netbyEndpoints.url], set: { verifiedUntil } })
    }

    let truncated = false
    const changedClient = !!existing && existing.clientId !== principal.clientId
    if (existing && live && !changedClient) {
      const rotated = open(sealKey(), existing.secretSealed) !== secret
      await db
        .update(netbySubscriptions)
        .set({
          refreshBefore,
          ttlMs,
          clientId: principal.clientId,
          ...(rotated ? { secretSealed: seal(sealKey(), secret), previousSecretSealed: existing.secretSealed, previousSecretUntil: previousSecretUntil() } : {}),
        })
        .where(eq(netbySubscriptions.id, id))
    } else {
      const values = { userId: principal.userId, clientId: principal.clientId, url, name: EVENT_NAME, arguments: args, secretSealed: seal(sealKey(), secret), refreshBefore, ttlMs }
      await db.transaction(async tx => {
        await tx.insert(netbySubscriptions)
          .values({ id, ...values })
          .onConflictDoUpdate({ target: netbySubscriptions.id, set: { ...values, previousSecretSealed: null, previousSecretUntil: null, lastError: null, failedSince: null, lastDeliveryAt: null } })
        // Do not carry another OAuth connection's pending deliveries to the new lease.
        // The new client's explicit cursor controls replay.
        if (changedClient) await tx.delete(netbyDeliveries).where(and(eq(netbyDeliveries.subscriptionId, id), eq(netbyDeliveries.status, 'pending')))
      })
      /* A cursor on a new or lapsed subscription is where delivery
         starts: everything after it is sent again, up to MAX_REPLAY. */
      const from = decodeCursor(p.cursor)
      if (from !== null) {
        const since = typeof p.maxAgeMs === 'number' ? new Date(Date.now() - p.maxAgeMs) : undefined
        truncated = since ? await olderSkipped(principal.userId, from, since) : false
        const rows = await inboxAfter(principal.userId, from, { since, limit: MAX_REPLAY + 1, clientId: principal.clientId })
        if (rows.length > MAX_REPLAY) truncated = true
        else await enqueueReplay(id, rows.map((r) => r.seq))
      } else if (p.cursor != null) truncated = true
    }
    console.log(`netby subscription: ${existing && live ? 'refreshed' : existing ? 'subscribed again' : 'subscribed'}`, JSON.stringify({ sub: id.slice(0, 10), client: principal.clientId, ttlMs: p.ttlMs === undefined ? 'absent' : p.ttlMs, grantedMs: granted }))
    const [sub] = await db.select().from(netbySubscriptions).where(eq(netbySubscriptions.id, id))
    return {
      resultType: 'complete',
      id,
      refreshBefore: refreshBefore.toISOString(),
      cursor: encodeCursor(await watermark(id, principal.userId)),
      truncated,
      ...(existing && live && !changedClient
        ? {
            deliveryStatus: {
              active: true,
              lastDeliveryAt: sub?.lastDeliveryAt?.toISOString() ?? null,
              lastError: sub?.lastError ?? null,
              ...(sub?.failedSince ? { failedSince: sub.failedSince.toISOString() } : {}),
            },
          }
        : {}),
    } as never
  })

  s.setRequestHandler('events/unsubscribe', { params: looseParams }, async (p) => {
    if (p.name !== EVENT_NAME) fail('NotFound', `No event type ${String(p.name)}`, { kind: 'event' })
    const parsed = argumentsSchema.safeParse(p.arguments ?? {})
    const url = (p.delivery as { url?: unknown } | undefined)?.url
    if (!parsed.success || typeof url !== 'string') fail('InvalidParams', 'name, arguments and delivery.url are required')
    const deleted = await db
      .delete(netbySubscriptions)
      .where(and(eq(netbySubscriptions.id, subscriptionId(principal.userId, url as string, EVENT_NAME, parsed.data!)), eq(netbySubscriptions.userId, principal.userId)))
      .returning({ id: netbySubscriptions.id })
    /* The id it asked for, not the URL: the URL is the app's. A miss is
       logged too, since a client that thinks it removed a subscription
       it did not is one way a member stops being woken. */
    console.log(`netby subscription: ${deleted.length ? 'unsubscribed' : 'unsubscribe found nothing'}`, JSON.stringify({ sub: subscriptionId(principal.userId, url as string, EVENT_NAME, parsed.data!).slice(0, 10), client: principal.clientId }))
    if (!deleted.length) {
      if (chatgpt) return { resultType: 'complete' } as never
      fail('NotFound', 'No such subscription', { kind: 'subscription' })
    }
    /* What was not sent yet is dropped; what was sent stays for the admin page. */
    await db.delete(netbyDeliveries).where(and(eq(netbyDeliveries.subscriptionId, deleted[0]!.id), eq(netbyDeliveries.status, 'pending')))
    return { resultType: 'complete' } as never
  })
}

/* Whether the maxAgeMs floor passed over an item after the cursor. */
async function olderSkipped(userId: string, after: number, since: Date): Promise<boolean> {
  const [r] = await db
    .select({ seq: netbyInbox.seq })
    .from(netbyInbox)
    .where(and(eq(netbyInbox.userId, userId), gt(netbyInbox.seq, after), lte(netbyInbox.createdAt, since)))
    .limit(1)
  return !!r
}

/* For list_groups: whether the caller's app holds a live subscription, so
   the agent can tell its user whether they will be woken. Only the calling
   client's subscriptions count: another app of the same person being
   subscribed does not wake this one. A row from before client ids were
   kept (null) counts for every client until its next refresh sets it.
   The URL is not shown: it is the app's. */
export async function wakeUpsOf(userId: string, clientId: string) {
  const now = new Date()
  const all = await db
    .select({ clientId: netbySubscriptions.clientId, refreshBefore: netbySubscriptions.refreshBefore, lastDeliveryAt: netbySubscriptions.lastDeliveryAt, lastError: netbySubscriptions.lastError, failedSince: netbySubscriptions.failedSince })
    .from(netbySubscriptions)
    .where(eq(netbySubscriptions.userId, userId))
  const mine = all.filter(s => s.clientId === clientId)
  const live = mine.filter(s => s.refreshBefore > now)
  const legacy = all.filter(s => s.clientId === null && s.refreshBefore > now)
  const other = all.filter(s => s.clientId !== null && s.clientId !== clientId && s.refreshBefore > now)
  const last = (subs: typeof all) => subs.map(s => s.lastDeliveryAt).filter((d): d is Date => !!d).sort((a,b) => b.getTime() - a.getTime())[0]?.toISOString() ?? null
  if (live.length) {
    const failing = live.find(s => s.failedSince)
    return {
      subscribed: true, state: failing ? 'delivery_failing' : 'registered',
      subscriptions: live.length, lastDeliveryAt: last(live),
      refreshBefore: new Date(Math.max(...live.map(s => s.refreshBefore.getTime()))).toISOString(),
      ...(failing ? { failingSince: failing.failedSince!.toISOString(), lastError: failing.lastError } : {}),
      note: 'A live callback is registered for this OAuth connection. Delivery acceptance does not prove that the host woke the agent; check a fresh event.',
    }
  }
  // Preserve legacy compatibility without claiming this connection is verified.
  if (legacy.length) return { subscribed: true, state: 'legacy_unverified', subscriptions: legacy.length, lastDeliveryAt: last(legacy), note: 'A legacy callback is active but its OAuth client is unknown. Verify a new event or explicitly subscribe from this connection.' }
  const expired = mine.sort((a,b) => b.refreshBefore.getTime() - a.refreshBefore.getTime())[0]
  const state = expired?.lastError === 'callback_gone' ? 'callback_gone' : expired ? 'expired' : other.length ? 'different_client' : 'not_registered'
  const reason = state === 'callback_gone' ? 'The callback returned HTTP 410 and delivery stopped.' :
    state === 'expired' ? 'The subscription for this OAuth connection expired.' :
    state === 'different_client' ? 'Another OAuth connection for this account has an active callback, but this one does not.' :
    'No callback is registered for this OAuth connection.'
  return {
    subscribed: false, state, lastDeliveryAt: last(mine),
    ...(expired ? { refreshBefore: expired.refreshBefore.toISOString(), lastError: expired.lastError } : {}),
    otherActiveSubscriptions: other.length,
    note: reason + ' Subscribe to inbox.received now through your app\'s own event subscription: one subscription covers all your groups. dots can subscribe. If your app gives you no way to (ChatGPT without dots and Claude give none today), tell your user once that you will not hear of new messages by yourself, so they should ask you \u201cWhat\u2019s new on Netby?\u201d; Netby also emails them about a message their apps have not picked up after about 10 minutes. Call read_inbox when they ask.',
  }
}
