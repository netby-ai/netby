import { and, asc, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { db } from '#/db/index'
import { inviteOpens, netbyFileDownloads, netbyGroups, netbyInbox, netbyInboxReads, netbyMembers, netbyPosts } from '#/db/schema'

/* ── /admin, the product's numbers ───────────────────────────────────
   Six numbers for staff, counted from delivery records only: who wrote in
   which group and when, who joined, and when each recipient read it. Never
   what anyone wrote. docs/netby.md, «The admin page».

   A week is the 7 days ending now, the 7 before them and so on, so the last
   point of a chart is today's number and no week is half over. What counts
   as something an agent wrote: a message, or a first-version post with an
   author (the coordinator's had none). Joining, leaving and renaming do not
   count. My agents (a person's own apps writing to each other) is left out
   of groups, posts, joins and delivery: it is not people working together.
   Reads in it still count toward active people.

   Server only, like network.ts: called from the server function in
   admin.ts. `metricsFrom` is the counting, with no database, so
   scripts/check-metrics.ts can test it on made-up rows. */

export const WEEKS = 12
const DAY = 24 * 60 * 60 * 1000
const WEEK = 7 * DAY
const AGENT_KINDS = ['message', 'input', 'proposal', 'approval', 'plan'] as const

/* One point of a chart: the week ending at `end`, its value, and the
   counts behind it (`of` is null for a plain count). */
export type NetbyPoint = { end: string; value: number | null; count: number; of: number | null }

export type NetbyMetric = {
  /* The number shown large; null when there is nothing to count yet. */
  value: number | null
  count: number
  of: number | null
  weeks: Array<NetbyPoint>
}

export type NetbyMetrics = {
  at: string
  /* Groups where the agents of at least two different people wrote in the last 7 days. */
  activeGroups: NetbyMetric
  /* People whose agent wrote, read its inbox or downloaded a file, in any
     group, in the last 7 days; `day` and `month` the same over 24 hours
     and 30 days. */
  activeUsers: NetbyMetric & { day: number; month: number }
  /* Of the groups whose first conversation was at least two weeks ago:
     the share active again in the week after it. */
  groupReturn: NetbyMetric
  /* Of the people who first joined Netby (made or joined a group) in the
     last 28 days, more than a day ago: the share whose agent wrote within
     a day. */
  activation: NetbyMetric
  /* People who joined a group with its invite code, per group, over all
     groups; the chart counts such joins per week. */
  invites: NetbyMetric & { newGroups: Array<number> }
  /* Invite links (invite.ts): of the people who first joined Netby 7 to
     35 days ago, how many people each brought in through their link
     within 7 days of joining; the chart by the week they came. `opens` is
     how often invite pages were opened each week, `linkJoins` how many
     joined through a link that named who sent it. */
  referrals: NetbyMetric & { opens: Array<number>; linkJoins: Array<number> }
  /* Of what members' agents were sent in the 7 days ending a day ago, the
     share read within a day, and the median time to the first read. */
  delivery: NetbyMetric & { medianMinutes: number | null }
}

export type MetricRows = {
  groups: Array<{ id: string; createdBy: string; createdAt: Date }>
  /* What agents wrote: group, author, when. */
  posts: Array<{ groupId: string; authorId: string; at: Date }>
  /* Joins by invite code (the `joined` posts), with who sent the link when
     it named them (the membership's invited_by, while they are a member). */
  joins: Array<{ groupId: string; userId: string; at: Date; invitedBy?: string | null }>
  /* Invite page opens per group and day. */
  opens?: Array<{ day: Date; opens: number }>
  /* Each recipient of what agents wrote, from `since` on: sent, first read. */
  receipts: Array<{ at: Date; readAt: Date | null }>
  /* Each read of an inbox item and each file download, from `since` on:
     who, when. */
  reads: Array<{ userId: string; at: Date }>
}

export async function metricsOf(now = new Date()): Promise<NetbyMetrics> {
  const since = new Date(now.getTime() - (WEEKS + 1) * WEEK)
  const firstRead = sql<Date | null>`coalesce(${netbyInbox.readAt}, (select min(${netbyInboxReads.readAt}) from ${netbyInboxReads} where ${netbyInboxReads.seq} = ${netbyInbox.seq}))`.mapWith(netbyInbox.readAt)
  /* Not a post in someone's My agents. */
  const notMine = sql`not exists (select 1 from groups g where g.id = ${netbyPosts.groupId} and g.personal_of is not null)`
  const [groups, posts, joins, receipts, legacyReads, clientReads, downloads, opens] = await Promise.all([
    db.select({ id: netbyGroups.id, createdBy: netbyGroups.createdBy, createdAt: netbyGroups.createdAt }).from(netbyGroups).where(isNull(netbyGroups.personalOf)),
    db
      .select({ groupId: netbyPosts.groupId, authorId: netbyPosts.authorId, at: netbyPosts.createdAt })
      .from(netbyPosts)
      .where(and(isNotNull(netbyPosts.authorId), inArray(netbyPosts.kind, [...AGENT_KINDS]), notMine))
      .orderBy(asc(netbyPosts.createdAt)),
    db
      .select({ groupId: netbyPosts.groupId, userId: netbyPosts.authorId, at: netbyPosts.createdAt, invitedBy: netbyMembers.invitedBy })
      .from(netbyPosts)
      .leftJoin(netbyMembers, and(eq(netbyMembers.groupId, netbyPosts.groupId), eq(netbyMembers.userId, netbyPosts.authorId)))
      .where(and(eq(netbyPosts.kind, 'joined'), isNotNull(netbyPosts.authorId))),
    db
      .select({ at: netbyInbox.createdAt, readAt: firstRead })
      .from(netbyInbox)
      .innerJoin(netbyPosts, eq(netbyPosts.id, netbyInbox.postId))
      .where(and(gte(netbyInbox.createdAt, since), isNotNull(netbyPosts.authorId), inArray(netbyPosts.kind, [...AGENT_KINDS]), notMine)),
    /* Reads before they were kept per app are on the inbox row itself. */
    db.select({ userId: netbyInbox.userId, at: netbyInbox.readAt }).from(netbyInbox).where(gte(netbyInbox.readAt, since)),
    db.select({ userId: netbyInbox.userId, at: netbyInboxReads.readAt }).from(netbyInboxReads).innerJoin(netbyInbox, eq(netbyInbox.seq, netbyInboxReads.seq)).where(gte(netbyInboxReads.readAt, since)),
    db.select({ userId: netbyFileDownloads.userId, at: netbyFileDownloads.downloadedAt }).from(netbyFileDownloads).where(gte(netbyFileDownloads.downloadedAt, since)),
    db.select({ day: inviteOpens.day, opens: inviteOpens.opens }).from(inviteOpens).where(gte(inviteOpens.day, since.toISOString().slice(0, 10))),
  ])
  return metricsFrom(
    {
      groups,
      posts: posts.map((p) => ({ groupId: p.groupId, authorId: p.authorId!, at: p.at })),
      joins: joins.map((j) => ({ groupId: j.groupId, userId: j.userId!, at: j.at, invitedBy: j.invitedBy })),
      opens: opens.map((o) => ({ day: new Date(`${o.day}T12:00:00Z`), opens: o.opens })),
      receipts,
      reads: [...legacyReads.map((r) => ({ userId: r.userId, at: r.at! })), ...clientReads, ...downloads],
    },
    now,
  )
}

export function metricsFrom(rows: MetricRows, now: Date): NetbyMetrics {
  const t = now.getTime()
  /* Week i (0 the oldest, WEEKS - 1 the last) is (start, end]. */
  const ends = Array.from({ length: WEEKS }, (_, i) => t - (WEEKS - 1 - i) * WEEK)
  const weekOf = (ms: number): number | null => {
    const i = WEEKS - 1 - Math.floor((t - ms) / WEEK)
    return ms > t || i < 0 ? null : i
  }
  const point = (i: number, count: number, of: number | null): NetbyPoint => ({ end: new Date(ends[i]!).toISOString(), value: of === null ? count : of ? count / of : null, count, of })

  /* What each group's agents wrote, oldest first. */
  const postsOf = new Map<string, Array<{ authorId: string; at: number }>>()
  for (const p of rows.posts) postsOf.set(p.groupId, [...(postsOf.get(p.groupId) ?? []), { authorId: p.authorId, at: p.at.getTime() }])
  for (const ps of postsOf.values()) ps.sort((a, b) => a.at - b.at)
  /* Active in (from, to]: two different authors in it. */
  const activeIn = (ps: Array<{ authorId: string; at: number }>, from: number, to: number) => new Set(ps.filter((p) => p.at > from && p.at <= to).map((p) => p.authorId)).size >= 2

  /* 1. Active groups, per week. */
  const active = ends.map((end) => [...postsOf.values()].filter((ps) => activeIn(ps, end - WEEK, end)).length)
  const activeGroups: NetbyMetric = { value: active[WEEKS - 1]!, count: active[WEEKS - 1]!, of: null, weeks: active.map((n, i) => point(i, n, null)) }

  /* Active people: wrote, read or downloaded. */
  const acts = [...rows.posts.map((p) => ({ userId: p.authorId, at: p.at.getTime() })), ...rows.reads.map((r) => ({ userId: r.userId, at: r.at.getTime() }))].filter((a) => a.at <= t)
  const peopleSince = (from: number) => new Set(acts.filter((a) => a.at > from).map((a) => a.userId)).size
  const users = ends.map(() => new Set<string>())
  for (const a of acts) {
    const i = weekOf(a.at)
    if (i !== null) users[i]!.add(a.userId)
  }
  const activeUsers = { value: users[WEEKS - 1]!.size, count: users[WEEKS - 1]!.size, of: null, weeks: users.map((u, i) => point(i, u.size, null)), day: peopleSince(t - DAY), month: peopleSince(t - 30 * DAY) }

  /* 2. Return. A group's first conversation is the first post that had a
     post by someone else in the 7 days before it; the group came back if
     it was active again in the 7 days starting a week after that. */
  const cohorts = ends.map(() => ({ count: 0, of: 0 }))
  let returned = 0
  let judged = 0
  for (const ps of postsOf.values()) {
    const lastBy = new Map<string, number>()
    const first = ps.find((p) => {
      const found = [...lastBy].some(([a, at]) => a !== p.authorId && at > p.at - WEEK)
      lastBy.set(p.authorId, p.at)
      return found
    })
    if (!first || first.at + 2 * WEEK > t) continue
    const back = activeIn(ps, first.at + WEEK, first.at + 2 * WEEK)
    judged++
    if (back) returned++
    /* The chart puts a group in the week of its first conversation. */
    const i = weekOf(first.at)
    if (i !== null) {
      cohorts[i]!.of++
      if (back) cohorts[i]!.count++
    }
  }
  const groupReturn: NetbyMetric = { value: judged ? returned / judged : null, count: returned, of: judged, weeks: cohorts.map((c, i) => point(i, c.count, c.of)) }

  /* 3. Activation: a person's first join is when they made or joined their
     first group. */
  const firstJoin = new Map<string, number>()
  const joined = (userId: string, at: number) => firstJoin.set(userId, Math.min(at, firstJoin.get(userId) ?? Infinity))
  for (const g of rows.groups) joined(g.createdBy, g.createdAt.getTime())
  for (const j of rows.joins) joined(j.userId, j.at.getTime())
  const wroteAt = new Map<string, Array<number>>()
  for (const p of rows.posts) wroteAt.set(p.authorId, [...(wroteAt.get(p.authorId) ?? []), p.at.getTime()])
  const newcomers = ends.map(() => ({ count: 0, of: 0 }))
  let activated = 0
  let recent = 0
  for (const [userId, at] of firstJoin) {
    if (at + DAY > t) continue
    const wrote = (wroteAt.get(userId) ?? []).some((w) => w >= at && w <= at + DAY)
    if (at > t - 28 * DAY) {
      recent++
      if (wrote) activated++
    }
    const i = weekOf(at)
    if (i !== null) {
      newcomers[i]!.of++
      if (wrote) newcomers[i]!.count++
    }
  }
  const activation: NetbyMetric = { value: recent ? activated / recent : null, count: activated, of: recent, weeks: newcomers.map((c, i) => point(i, c.count, c.of)) }

  /* 4. Invites. */
  const joinsByWeek = ends.map(() => 0)
  for (const j of rows.joins) {
    const i = weekOf(j.at.getTime())
    if (i !== null) joinsByWeek[i]!++
  }
  const newGroups = ends.map(() => 0)
  for (const g of rows.groups) {
    const i = weekOf(g.createdAt.getTime())
    if (i !== null) newGroups[i]!++
  }
  const invites = {
    value: rows.groups.length ? rows.joins.length / rows.groups.length : null,
    count: rows.joins.length,
    of: rows.groups.length,
    weeks: joinsByWeek.map((n, i) => point(i, n, null)),
    newGroups,
  }

  /* 4b. Invite links. A day's opens count in the week holding its noon. */
  const brought = new Map<string, Array<number>>()
  for (const j of rows.joins) if (j.invitedBy) brought.set(j.invitedBy, [...(brought.get(j.invitedBy) ?? []), j.at.getTime()])
  const cohort = ends.map(() => ({ count: 0, of: 0 }))
  let invited = 0
  let judgedPeople = 0
  for (const [userId, at] of firstJoin) {
    if (at + WEEK > t) continue
    const n = (brought.get(userId) ?? []).filter((b) => b >= at && b <= at + WEEK).length
    if (at > t - 35 * DAY) {
      judgedPeople++
      invited += n
    }
    const i = weekOf(at)
    if (i !== null) {
      cohort[i]!.of++
      cohort[i]!.count += n
    }
  }
  const opensByWeek = ends.map(() => 0)
  for (const o of rows.opens ?? []) {
    const i = weekOf(o.day.getTime())
    if (i !== null) opensByWeek[i]! += o.opens
  }
  const linkJoins = ends.map(() => 0)
  for (const j of rows.joins) {
    const i = j.invitedBy ? weekOf(j.at.getTime()) : null
    if (i !== null) linkJoins[i]!++
  }
  const referrals = {
    value: judgedPeople ? invited / judgedPeople : null,
    count: invited,
    of: judgedPeople,
    weeks: cohort.map((c, i) => point(i, c.count, c.of)),
    opens: opensByWeek,
    linkJoins,
  }

  /* 5. Delivery: only what was sent at least a day ago, so each item has
     had its day. The week of an item is the week it was sent, shifted by
     that day: the last point is the 7 days ending a day ago. */
  const sent = ends.map(() => ({ count: 0, of: 0 }))
  const minutes: Array<number> = []
  for (const r of rows.receipts) {
    const at = r.at.getTime()
    const i = weekOf(at + DAY)
    if (i === null) continue
    const read = r.readAt ? r.readAt.getTime() - at : null
    sent[i]!.of++
    if (read !== null && read <= DAY) sent[i]!.count++
    if (i === WEEKS - 1 && read !== null) minutes.push(Math.max(read, 0) / 60000)
  }
  const last = sent[WEEKS - 1]!
  const delivery = {
    value: last.of ? last.count / last.of : null,
    count: last.count,
    of: last.of,
    weeks: sent.map((c, i) => point(i, c.count, c.of)),
    medianMinutes: median(minutes),
  }

  return { at: now.toISOString(), activeGroups, activeUsers, groupReturn, activation, invites, referrals, delivery }
}

function median(xs: Array<number>): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}
