import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '#/db'
import { netbyDeliveries, netbySubscriptions } from '#/db/schema'
import { sameApp } from './apps'
import { safeError } from './log'

/* How long a webhook subscription lives, and what keeps it alive.
   docs/netby.md, «Webhook».

   ChatGPT subscribes without ttlMs and does not refresh, so a
   subscription granted a day (or an hour, before 2026-12-27) lapsed while
   the person was still using Netby, and nothing woke their agent. Now:

   - A subscribe without ttlMs (or with ttlMs: null) is granted 30 days.
     The spec leaves the default to the server; a day is its guidance,
     not a ceiling. Subscriptions are kept in Postgres, so a long grant
     survives restarts, as the spec asks of one.
   - Such a subscription is renewed for another 30 days whenever the same
     app calls Netby with the person's token (auth.ts, about once a minute
     per token), and brought back if it lapsed in the last 7 days. A
     subscription made with a number for ttlMs is left to the client: it
     asked for that lifetime, and the spec says a grant should not exceed
     it.
   - What a TTL no longer cleans up, failing deliveries do: a subscription
     whose deliveries have failed for 3 days, and failed again in the last
     day, is removed (prune in delivery.ts). One failure followed by quiet
     days does not count. */

const DAY_MS = 86_400_000
export const DEFAULT_TTL_MS = 30 * DAY_MS
export const MAX_TTL_MS = 30 * DAY_MS
/* A lapsed subscription is kept this long, so that the app's next call
   can bring it back; prune deletes it after. */
export const REVIVE_WITHIN_MS = 7 * DAY_MS
/* Renewed only when less than this is left, so the write happens about
   once a day per subscription, not on every request. */
const RENEW_WHEN_LEFT_MS = DEFAULT_TTL_MS - DAY_MS
export const DROP_AFTER_FAILING_MS = 3 * DAY_MS
const STILL_FAILING_WITHIN_MS = DAY_MS

const ms = (n: number) => sql`${`${n} milliseconds`}::interval`

/* That this person's app (an OAuth client) called Netby: its
   server-default subscriptions live another 30 days. The app is matched
   as in wakeUpsOf (sameApp): ChatGPT's connector and its directory app
   are one app, so dots' subscription made through one is kept alive by
   calls through the other. A row from before client ids were kept (null)
   counts for every client. Never fails the request. */
export async function renewSubscriptions(userId: string, clientId: string): Promise<void> {
  if (!clientId) return
  try {
    /* Usually nothing is due: a subscription is written about once a day. */
    const due = await db.execute<{ id: string; client_id: string | null }>(sql`
      select id, client_id from subscriptions
      where user_id = ${userId}
        and ttl_ms is null
        and refresh_before > now() - ${ms(REVIVE_WITHIN_MS)}
        and refresh_before < now() + ${ms(RENEW_WHEN_LEFT_MS)}`)
    const ids = due.rows.filter((r) => r.client_id === null || sameApp(r.client_id, clientId)).map((r) => r.id)
    if (!ids.length) return
    const renewed = await db.execute<{ id: string; old: Date | string }>(sql`
      with due as (
        select id, refresh_before as old from subscriptions
        where id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
          and ttl_ms is null
          and refresh_before > now() - ${ms(REVIVE_WITHIN_MS)}
          and refresh_before < now() + ${ms(RENEW_WHEN_LEFT_MS)}
        for update skip locked)
      update subscriptions s set refresh_before = now() + ${ms(DEFAULT_TTL_MS)}
      from due where s.id = due.id
      returning s.id, due.old`)
    for (const r of renewed.rows) {
      const lapsed = new Date(r.old).getTime() <= Date.now()
      console.log(`netby subscription: ${lapsed ? 'revived' : 'renewed'}`, JSON.stringify({ sub: r.id.slice(0, 10), client: clientId, ...(lapsed ? { lapsedAt: new Date(r.old).toISOString() } : {}) }))
    }
  } catch (e) {
    console.error('netby subscription renew:', safeError(e))
  }
}

/* Subscriptions whose endpoint has failed for 3 days and still fails:
   removed with their pending deliveries. Sent and abandoned deliveries
   stay for the admin page, as after an unsubscribe. */
export async function dropFailingSubscriptions(): Promise<Array<string>> {
  const dropped = await db.execute<{ id: string; client_id: string | null }>(sql`
    delete from subscriptions s
    where s.failed_since < now() - ${ms(DROP_AFTER_FAILING_MS)}
      and exists (
        select 1 from deliveries d
        where d.subscription_id = s.id and d.status = 'abandoned'
          and d.last_error is not null and d.last_error not in ('expired', 'gone')
          and d.finished_at > now() - ${ms(STILL_FAILING_WITHIN_MS)})
    returning s.id, s.client_id`)
  const ids = dropped.rows.map((r) => r.id)
  if (ids.length) {
    await db.delete(netbyDeliveries).where(and(inArray(netbyDeliveries.subscriptionId, ids), eq(netbyDeliveries.status, 'pending')))
    for (const r of dropped.rows) console.log('netby subscription: dropped after failing deliveries', JSON.stringify({ sub: r.id.slice(0, 10), client: r.client_id }))
  }
  return ids
}

/* Lapsed past the time it could be brought back. */
export async function pruneLapsedSubscriptions(): Promise<void> {
  await db.delete(netbySubscriptions).where(sql`${netbySubscriptions.refreshBefore} < now() - ${ms(REVIVE_WITHIN_MS)}`)
}
