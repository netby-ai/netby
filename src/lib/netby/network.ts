import { asc, desc, inArray, sql } from 'drizzle-orm'
import { db } from '#/db/index'
import { filesOfPosts } from './files'
import { netbyDeliveries, netbyGroups, netbyInbox, netbyInboxReads, netbyMembers, netbyPosts, netbySubscriptions } from '#/db/schema'

/* ── /admin ──────────────────────────────────────────────────────────
   The experiment's network for staff to debug: every group, its members,
   who wrote when, who it went to, whether they read it, and every
   webhook delivery that tried to wake them. docs/netby.md, «The admin page».

   Never what members wrote: a message shows its size and when it was
   delivered, a file its type and size. Each time staff opens the page an
   event is written (`admin.viewed`). The callback URLs are shown by host
   only, and the secrets never leave the database.

   Server only: read through the server function in admin.ts, never
   imported by a component, or the database code goes into the browser's
   bundle. */

const GROUPS = 50
const POSTS_PER_GROUP = 300

export type NetbyDelivery = {
  subscriptionId: string
  status: 'pending' | 'delivered' | 'abandoned'
  attempts: number
  queuedAt: string
  finishedAt: string | null
  nextAttemptAt: string | null
  lastError: string | null
}

export type NetbyRecipient = { userId: string; name: string; itemId: string; readAt: string | null; deliveries: Array<NetbyDelivery> }

export type NetbyPost = {
  id: string
  at: string
  kind: string
  authorId: string | null
  author: string
  /* A message's size in bytes; its text is never shown here. */
  size: number | null
  /* When its text was deleted (content.ts), and, before 2026-12-31 or for
     a post that reached nobody, when it counted as delivered. */
  deliveredAt: string | null
  contentDeletedAt: string | null
  /* What a group event changed (a new name), in words. Null for a message
     and for a first-version post, whose content is a member's. */
  content: string | null
  /* Files sent with it: type and size only. */
  files: Array<{ mimeType: string; size: number; deleted: boolean }>
  recipients: Array<NetbyRecipient>
}

export type NetbyGroup = {
  id: string
  title: string
  inviteCode: string
  createdAt: string
  members: Array<{ userId: string; name: string; account: string | null; joinedAt: string }>
  posts: Array<NetbyPost>
  more: boolean
}

export type NetbySubscriptionRow = {
  id: string
  userId: string
  account: string | null
  host: string
  arguments: string
  createdAt: string
  refreshBefore: string
  live: boolean
  lastDeliveryAt: string | null
  lastError: string | null
  failedSince: string | null
}

export type NetbyNetwork = { groups: Array<NetbyGroup>; subscriptions: Array<NetbySubscriptionRow> }

/* The page's data; `accountsOf` names accounts (the check script
   passes its own). */
export async function networkOf(accountsOf: (ids: Array<string>) => Promise<Map<string, string>>): Promise<NetbyNetwork> {
  const groups = await db.select().from(netbyGroups).orderBy(desc(netbyGroups.createdAt)).limit(GROUPS)
  const ids = groups.map((g) => g.id)
  const [members, posts, subs] = await Promise.all([
    ids.length ? db.select().from(netbyMembers).where(inArray(netbyMembers.groupId, ids)).orderBy(asc(netbyMembers.joinedAt)) : [],
    ids.length ? db.select().from(netbyPosts).where(inArray(netbyPosts.groupId, ids)).orderBy(asc(netbyPosts.createdAt)) : [],
    db.select().from(netbySubscriptions).orderBy(desc(netbySubscriptions.createdAt)),
  ])

  /* The newest posts of each group, oldest first. */
  const byGroup = new Map<string, Array<(typeof posts)[number]>>()
  for (const p of posts) byGroup.set(p.groupId, [...(byGroup.get(p.groupId) ?? []), p])
  const shown = new Map([...byGroup].map(([g, ps]) => [g, ps.slice(-POSTS_PER_GROUP)]))
  const postIds = [...shown.values()].flat().map((p) => p.id)

  const inbox = postIds.length ? await db.select().from(netbyInbox).where(inArray(netbyInbox.postId, postIds)).orderBy(asc(netbyInbox.seq)) : []
  const seqs = inbox.map((r) => r.seq)
  /* First read by any of the recipient's clients. */
  const reads = seqs.length
    ? await db.select({ seq: netbyInboxReads.seq, at: sql<Date>`min(${netbyInboxReads.readAt})`.mapWith(netbyInboxReads.readAt) }).from(netbyInboxReads).where(inArray(netbyInboxReads.seq, seqs)).groupBy(netbyInboxReads.seq)
    : []
  const firstReadOf = new Map(reads.map((r) => [r.seq, r.at]))
  const deliveries = seqs.length ? await db.select().from(netbyDeliveries).where(inArray(netbyDeliveries.seq, seqs)).orderBy(asc(netbyDeliveries.createdAt)) : []

  const accounts = await accountsOf([...members.map((m) => m.userId), ...subs.map((s) => s.userId)])
  const nameIn = new Map(members.map((m) => [`${m.groupId}:${m.userId}`, m.displayName]))
  const deliveriesOf = new Map<number, Array<NetbyDelivery>>()
  for (const d of deliveries) {
    if (d.seq === null) continue
    deliveriesOf.set(d.seq, [
      ...(deliveriesOf.get(d.seq) ?? []),
      {
        subscriptionId: d.subscriptionId,
        status: d.status,
        attempts: d.attempts,
        queuedAt: d.createdAt.toISOString(),
        finishedAt: d.finishedAt?.toISOString() ?? null,
        nextAttemptAt: d.status === 'pending' ? d.nextAttemptAt.toISOString() : null,
        lastError: d.lastError,
      },
    ])
  }
  const recipientsOf = new Map<string, Array<NetbyRecipient>>()
  for (const r of inbox) {
    recipientsOf.set(r.postId, [
      ...(recipientsOf.get(r.postId) ?? []),
      {
        userId: r.userId,
        name: nameIn.get(`${r.groupId}:${r.userId}`) ?? 'a former member',
        itemId: `itm_${r.seq}`,
        readAt: (r.readAt ?? firstReadOf.get(r.seq))?.toISOString() ?? null,
        deliveries: deliveriesOf.get(r.seq) ?? [],
      },
    ])
  }

  const filesOf = await filesOfPosts([...shown.values()].flat().map((p) => p.id))

  const now = Date.now()
  return {
    groups: groups.map((g) => ({
      id: g.id,
      title: g.title,
      inviteCode: g.inviteCode,
      createdAt: g.createdAt.toISOString(),
      members: members
        .filter((m) => m.groupId === g.id)
        .map((m) => ({ userId: m.userId, name: m.displayName, account: accounts.get(m.userId) ?? (m.userId.startsWith('telegram:') ? 'Telegram only' : null), joinedAt: m.joinedAt.toISOString() })),
      posts: (shown.get(g.id) ?? []).map((p) => ({
        id: p.id,
        at: p.createdAt.toISOString(),
        kind: p.kind,
        authorId: p.authorId,
        author: p.authorId ? (nameIn.get(`${g.id}:${p.authorId}`) ?? 'a former member') : 'coordinator (first version)',
        size: p.size,
        deliveredAt: p.deliveredAt?.toISOString() ?? null,
        contentDeletedAt: p.contentDeletedAt?.toISOString() ?? null,
        content: p.kind === 'recoded' ? 'made a new invite code' : p.kind === 'named' ? `now called "${(p.body as { to: string }).to}" (was "${(p.body as { from: string }).from}")` : p.kind === 'renamed' ? `renamed from "${(p.body as { from: string }).from}" to "${(p.body as { to: string }).to}"` : null,
        recipients: recipientsOf.get(p.id) ?? [],
        files: (filesOf.get(p.id) ?? []).map((f) => ({ mimeType: f.mimeType, size: f.size, deleted: 'deleted' in f })),
      })),
      more: (byGroup.get(g.id)?.length ?? 0) > POSTS_PER_GROUP,
    })),
    subscriptions: subs.map((s) => ({
      id: s.id,
      userId: s.userId,
      account: accounts.get(s.userId) ?? null,
      host: hostOf(s.url),
      arguments: JSON.stringify(s.arguments),
      createdAt: s.createdAt.toISOString(),
      refreshBefore: s.refreshBefore.toISOString(),
      live: s.refreshBefore.getTime() > now,
      lastDeliveryAt: s.lastDeliveryAt?.toISOString() ?? null,
      lastError: s.lastError,
      failedSince: s.failedSince?.toISOString() ?? null,
    })),
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return '?'
  }
}
