import { and, eq, gt, inArray, isNotNull, lt, sql } from 'drizzle-orm'
import { db } from '#/db'
import type { Tx } from './store'
import { appName } from './apps'
import { netbyDeliveries, netbyInbox, netbyPosts, netbySubscriptions } from '#/db/schema'
import { open } from '#/lib/seal'
import { noticeBrowserOnly } from './browser'
import { sealKey } from './config'
import { sweepContent } from './content'
import { noticeMissed } from './missed'
import { noticeLonelyGroups } from './teammate'
import { noticeWelcome } from './welcome'
import { pruneReports, sendReports } from './reports'
import { safeError } from './log'
import { alert } from './alerts'
import { dropFailingSubscriptions, pruneLapsedSubscriptions } from './subscriptions'
import { drainTelegram, enqueueTelegram, pruneTelegram } from './telegram/outbox'
import { newWebhookId, postSigned, type ErrorCategory } from './webhook'

/* The outbox between a member's inbox and the webhooks of their agents.

   Every inbox row becomes one delivery per callback URL among the live
   subscriptions of its owner. The request that wrote the row tries it at once
   (drainSoon); whatever is left — a deploy, a refused POST — the retry
   loop sends (runDeliveries, started in the web process by
   ensureDeliveryLoop). Retries keep
   the webhook-id and the body, with a fresh timestamp and signature, and
   stop after MAX_ATTEMPTS within about 13 minutes; 410 and 413 stop at
   once. The first retry comes 5 seconds after a failure, so one dropped
   request costs seconds, not half a minute. docs/netby.md, «Speed». */

export const EVENT_NAME = 'inbox.received'
export const MAX_ATTEMPTS = 5
const BACKOFF_MS = [5_000, 30_000, 120_000, 600_000]
const LEASE_MS = 60_000
const PREVIOUS_SECRET_GRACE_MS = 5 * 60_000

type InboxRow = { seq: number; userId: string; groupId: string }

export const encodeCursor = (seq: number) => `c1.${seq}`
export function decodeCursor(cursor: unknown): number | null {
  if (typeof cursor !== 'string') return null
  const m = /^c1\.(\d{1,15})$/.exec(cursor)
  return m ? Number(m[1]) : null
}

type LiveSub = { id: string; userId: string; url: string; arguments: unknown; refreshBefore: Date; clientId?: string | null }

const hasGroupId = (args: unknown) => !!(args as { groupId?: string } | null)?.groupId

/* Every subscription gets every group: a groupId in its arguments, from
   when it was a filter, is ignored. So an app that subscribed once per
   group, or once per group and once for all, would be woken several
   times for one item; each item goes once to each callback URL instead,
   through one of the subscriptions that share it: one made without a
   groupId first, then the one refreshed last. */
export function oneSubscriptionPerUrl(subs: Array<LiveSub>): Array<LiveSub> {
  const chosen = new Map<string, LiveSub>()
  for (const s of subs) {
    const key = JSON.stringify([s.userId, s.url])
    const had = chosen.get(key)
    const better =
      !had ||
      (hasGroupId(had.arguments) && !hasGroupId(s.arguments)) ||
      (hasGroupId(had.arguments) === hasGroupId(s.arguments) &&
        (s.refreshBefore > had.refreshBefore || (s.refreshBefore.getTime() === had.refreshBefore.getTime() && s.id < had.id)))
    if (better) chosen.set(key, s)
  }
  return [...chosen.values()]
}

/* ChatGPT's MCP Events contract requires webhook-id to be the eventId.
   Other MCP clients keep the prior independent delivery id; queued retries
   keep the original id unchanged through a rolling deployment. */
export const webhookIdFor = (seq: number, clientId: string | null | undefined) =>
  appName(clientId) === 'ChatGPT' ? `itm_${seq}` : newWebhookId()

/* Write webhook outbox rows in the same transaction as their inbox rows.
   A process killed just after commit can no longer lose the event. */
export async function queueWebhooks(tx: Tx, rows: Array<InboxRow>): Promise<void> {
  if (!rows.length) return

  const users = [...new Set(rows.map((r) => r.userId))]
  const subs = oneSubscriptionPerUrl(
    await tx
      .select({ id: netbySubscriptions.id, userId: netbySubscriptions.userId, url: netbySubscriptions.url, arguments: netbySubscriptions.arguments, refreshBefore: netbySubscriptions.refreshBefore, clientId: netbySubscriptions.clientId })
      .from(netbySubscriptions)
      .where(and(inArray(netbySubscriptions.userId, users), gt(netbySubscriptions.refreshBefore, new Date()))).for('key share'),
  )
  /* A row that is the person's own post (My agents, store.ts) does not
     wake the app that wrote it. */
  const own = new Map(
    (
      await tx
        .select({ seq: netbyInbox.seq, clientId: netbyPosts.clientId })
        .from(netbyInbox)
        .innerJoin(netbyPosts, eq(netbyPosts.id, netbyInbox.postId))
        .where(and(inArray(netbyInbox.seq, rows.map((r) => r.seq)), eq(netbyPosts.authorId, netbyInbox.userId)))
    ).map((r) => [r.seq, r.clientId]),
  )
  const values = rows.flatMap((r) =>
    subs
      .filter((s) => s.userId === r.userId && !(own.has(r.seq) && own.get(r.seq) != null && own.get(r.seq) === s.clientId))
      .map((s) => ({ subscriptionId: s.id, webhookId: webhookIdFor(r.seq, s.clientId), seq: r.seq })),
  )
  if (values.length) await tx.insert(netbyDeliveries).values(values)
}

/* Only after commit: deliver from the durable outbox, and keep the other
   channels unchanged. */
export async function enqueueForInbox(rows: Array<InboxRow>): Promise<void> {
  await enqueueTelegram(rows).catch((e) => console.error('netby telegram enqueue:', safeError(e)))
  void noticeBrowserOnly(rows).catch((e) => console.error('netby browser notice:', safeError(e)))
  drainSoon()
}

/* Replay for a new (or lapsed) subscription that came with a cursor. */
export async function enqueueReplay(subscriptionId: string, seqs: Array<number>): Promise<void> {
  if (!seqs.length) return
  await db.transaction(async (tx) => {
    const [sub] = await tx.select({ clientId: netbySubscriptions.clientId }).from(netbySubscriptions).where(eq(netbySubscriptions.id, subscriptionId)).for('update')
    if (!sub) return
    const still = await tx.select({ seq: netbyInbox.seq }).from(netbyInbox).where(inArray(netbyInbox.seq, seqs)).for('key share')
    const pending = await tx.select({ seq: netbyDeliveries.seq }).from(netbyDeliveries).where(and(eq(netbyDeliveries.subscriptionId, subscriptionId), eq(netbyDeliveries.status, 'pending'), inArray(netbyDeliveries.seq, seqs)))
    const alreadyPending = new Set(pending.map(r => r.seq))
    const replay = still.filter(r => !alreadyPending.has(r.seq))
    if (replay.length) await tx.insert(netbyDeliveries).values(replay.map(({ seq }) => ({ subscriptionId, webhookId: webhookIdFor(seq, sub.clientId), seq })))
  })
  drainSoon()
}

/* The safe-to-persist position for a subscription: just before its oldest
   event not yet delivered or given up on, or the owner's newest inbox row
   when nothing is in flight. A client that persists it never skips one. */
export async function watermark(subscriptionId: string, userId: string): Promise<number> {
  const [pending] = await db
    .select({ min: sql<string | null>`min(${netbyDeliveries.seq})` })
    .from(netbyDeliveries)
    .where(and(eq(netbyDeliveries.subscriptionId, subscriptionId), eq(netbyDeliveries.status, 'pending'), isNotNull(netbyDeliveries.seq)))
  if (pending?.min != null) return Number(pending.min) - 1
  const [last] = await db
    .select({ max: sql<string | null>`max(${netbyInbox.seq})` })
    .from(netbyInbox)
    .where(eq(netbyInbox.userId, userId))
  return Number(last?.max ?? 0)
}

let draining: Promise<number> | null = null
let again = false
/* Best effort from the web process: the outbox row is already written, so
   a deploy that kills this loses nothing; the worker sends it. A call
   while a drain is running asks for one more pass after it, so a post
   made during a send goes out from here too, without waiting for the
   worker's next look. */
export function drainSoon() {
  if (draining) {
    again = true
    return
  }
  setImmediate(() => {
    if (draining) {
      again = true
      return
    }
    again = false
    draining = Promise.all([drain(), drainTelegram()])
      .then(([a, b]) => a + b)
      .catch((e) => {
        console.error('netby delivery:', safeError(e))
        alert('delivery failed', { detail: safeError(e) })
        return 0
      })
      .finally(() => {
        draining = null
        if (again) drainSoon()
      })
  })
}

/* Resolves once no drain started by drainSoon is running: for the checks. */
export async function drainsSettled(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setImmediate(r))
    if (!draining) return
    await draining
  }
}

/* Claims due deliveries (a lease, so the web process and the worker never
   send the same one at once) and sends them. Returns how many it tried. */
export async function drain(limit = 20): Promise<number> {
  const claimed = await db.execute<{ id: string }>(sql`
    update deliveries set next_attempt_at = now() + ${`${LEASE_MS} milliseconds`}::interval, attempts = attempts + 1
    where id in (
      select id from deliveries where status = 'pending' and next_attempt_at <= now()
      order by created_at limit ${limit} for update skip locked)
    returning id`)
  const ids = claimed.rows.map((r) => r.id)
  if (!ids.length) return 0
  const rows = await db.select().from(netbyDeliveries).where(inArray(netbyDeliveries.id, ids))
  await Promise.all(rows.map((d) => attempt(d).catch((e) => console.error('netby delivery attempt:', safeError(e)))))
  return rows.length
}

async function attempt(d: typeof netbyDeliveries.$inferSelect): Promise<void> {
  const [sub] = await db.select().from(netbySubscriptions).where(eq(netbySubscriptions.id, d.subscriptionId))
  if (!sub || sub.refreshBefore < new Date()) {
    await db.update(netbyDeliveries).set({ status: 'abandoned', lastError: 'expired', finishedAt: new Date() }).where(eq(netbyDeliveries.id, d.id))
    return
  }
  let body = d.body
  if (d.seq != null) {
    const [item] = await db.select().from(netbyInbox).where(eq(netbyInbox.seq, d.seq))
    if (!item) {
      await db.update(netbyDeliveries).set({ status: 'abandoned', lastError: 'gone', finishedAt: new Date() }).where(eq(netbyDeliveries.id, d.id))
      return
    }
    if (!body) {
      /* Ids only: nothing another member wrote travels in an event. The
         agent reads the item with read_inbox, under its own authorization. */
      body = JSON.stringify({
        eventId: `itm_${item.seq}`,
        name: EVENT_NAME,
        timestamp: item.createdAt.toISOString(),
        data: { itemId: `itm_${item.seq}`, groupId: item.groupId },
        cursor: encodeCursor(await watermark(sub.id, sub.userId)),
      })
      await db.update(netbyDeliveries).set({ body }).where(eq(netbyDeliveries.id, d.id))
    }
  }
  if (!body) return
  const sameLease = and(eq(netbySubscriptions.id, sub.id), sql`date_trunc('milliseconds', ${netbySubscriptions.refreshBefore}) = ${sub.refreshBefore.toISOString()}::timestamptz`, eq(netbySubscriptions.secretSealed, sub.secretSealed))
  const secrets = [open(sealKey(), sub.secretSealed)]
  if (sub.previousSecretSealed && sub.previousSecretUntil && sub.previousSecretUntil > new Date()) secrets.push(open(sealKey(), sub.previousSecretSealed))
  const sent = Date.now()
  const res = await postSigned(sub.url, body, { subscriptionId: sub.id, webhookId: d.webhookId, secrets })
  /* How long a member waited to be woken: from the post (the event's
     timestamp) to the receiver's answer, and the request's own share. */
  const posted = Date.parse((JSON.parse(body) as { timestamp?: string }).timestamp ?? '')
  console.log(
    `netby delivery: ${res.ok ? 'delivered' : `failed ${res.error}`}`,
    JSON.stringify({ attempt: d.attempts, httpStatus: res.status ?? null, sinceDeliveryQueued: Date.now() - d.createdAt.getTime(), sincePost: Number.isNaN(posted) ? null : Date.now() - posted, request: Date.now() - sent }),
  )
  if (res.ok) {
    await db.update(netbyDeliveries).set({ status: 'delivered', lastError: null, finishedAt: new Date() }).where(eq(netbyDeliveries.id, d.id))
    await db.update(netbySubscriptions).set({ lastDeliveryAt: new Date(), lastError: null, failedSince: null }).where(sameLease)
    return
  }
  const final = res.status === 410 || res.status === 413 || d.attempts >= MAX_ATTEMPTS
  await db
    .update(netbyDeliveries)
    .set(final ? { status: 'abandoned', lastError: res.error, finishedAt: new Date() } : { lastError: res.error, nextAttemptAt: new Date(Date.now() + BACKOFF_MS[d.attempts - 1]!) })
    .where(eq(netbyDeliveries.id, d.id))
  // A permanently gone ChatGPT callback must stop looking active. Guard
  // against a late 410 from an earlier lease/secret after a valid refresh.
  if (res.status === 410 && appName(sub.clientId) === 'ChatGPT') {
    await db.transaction(async tx => {
      const expired = await tx.update(netbySubscriptions).set({ refreshBefore: new Date(), lastError: 'callback_gone', failedSince: sub.failedSince ?? new Date() })
        .where(sameLease)
        .returning({ id: netbySubscriptions.id })
      if (expired.length) await tx.delete(netbyDeliveries).where(and(eq(netbyDeliveries.subscriptionId, sub.id), eq(netbyDeliveries.status, 'pending')))
    })
    return
  }
  if (res.status !== 410)
    await db
      .update(netbySubscriptions)
      .set({ lastError: res.error satisfies ErrorCategory, failedSince: sub.failedSince ?? new Date() })
      .where(sameLease)
}

export const previousSecretUntil = () => new Date(Date.now() + PREVIOUS_SECRET_GRACE_MS)

/* The retry loop: send what is due, every minute delete what members
   wrote 7 days ago or more (content.ts) and email
   whoever a message reached none of the apps of (missed.ts) and whoever
   is in no group with anyone a while after signing up (welcome.ts) or
   still alone in a group they started a day ago (teammate.ts), send the
   team agents' reports that are still waiting (reports.ts), and once in
   a while forget what is long done. */
export async function runDeliveries(opts: { stop: () => boolean; log?: (m: string) => void }) {
  const log = opts.log ?? ((m: string) => console.log(m))
  log('[netby] delivery loop started')
  let pruned = 0
  let swept = 0
  while (!opts.stop()) {
    let sent = 0
    try {
      sent = await drain()
      sent += await drainTelegram()
      if (Date.now() - swept > 60_000) {
        swept = Date.now()
        await sweepContent(log)
        await noticeMissed().catch((e) => log(`netby missed notice failed: ${safeError(e)}`))
        await noticeWelcome().catch((e) => log(`netby welcome notice failed: ${safeError(e)}`))
        await noticeLonelyGroups().catch((e) => log(`netby invite notice failed: ${safeError(e)}`))
        await sendReports().catch((e) => log(`netby reports failed: ${safeError(e)}`))
      }
      if (Date.now() - pruned > 600_000) {
        pruned = Date.now()
        await prune()
      }
    } catch (e) {
      log(`[netby] delivery failed: ${safeError(e)}`)
    }
    if (!sent) await new Promise((r) => setTimeout(r, 1_000))
  }
  log('[netby] delivery loop stopped')
}

async function prune() {
  await pruneTelegram()
  const week = new Date(Date.now() - 7 * 86_400_000)
  await db.delete(netbyDeliveries).where(and(inArray(netbyDeliveries.status, ['delivered', 'abandoned']), lt(netbyDeliveries.createdAt, week)))
  await dropFailingSubscriptions()
  await pruneLapsedSubscriptions()
  await pruneReports()
}

/* The retry loop runs in the web process: there is no worker service
   (docs/netby.md, «Delivery and retries»). Started by the first request —
   Render's health check asks every few seconds, so a fresh process starts
   it within seconds of booting, with no request from a member needed. On
   SIGTERM it stops taking new deliveries; an attempt in flight finishes
   and records its answer while the server drains its connections, and a
   process killed mid-send leaves its delivery under a lease the next one
   takes over. Set NETBY_DELIVERY_LOOP=off to keep it out of a process
   (scripts/check-netby.ts runs its own). */
let loop: Promise<void> | null = null
let stopping = false

export function ensureDeliveryLoop(): void {
  if (loop || process.env.NETBY_DELIVERY_LOOP === 'off') return
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => (stopping = true))
  loop = runDeliveries({ stop: () => stopping }).catch((e) => {
    console.error('[netby] delivery loop crashed:', safeError(e))
    alert('delivery loop stopped', { detail: safeError(e) })
  })
}
