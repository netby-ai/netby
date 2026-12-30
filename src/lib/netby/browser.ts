import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm'
import { db } from '#/db'
import { authUsers, netbyGroups, netbyInbox, netbyInboxReads, netbyMembers, netbyPosts } from '#/db/schema'
import { sendMail } from '#/lib/auth/mail'
import { SITE } from '#/lib/site'
import { forgetDelivered, KEEP_DAYS } from './content'
import { safeError } from './log'
import { inviteLink, inviteOrigin } from './invite'
import { isTelegramOnly } from './telegram/config'
import { createGroup, joinGroup, myAgentsId, NetbyError, post, WEB_CLIENT, type InboxRow } from './store'

/* The browser: the group's page on netby.ai (/groups/<id>) as one more
   app of a person's account, used by hand, like Telegram (docs/netby.md,
   «The browser»). Someone who opened an invite link and has neither an
   agent nor Telegram joins, reads and writes there.

   - A message written there carries `via: 'web'` and reaches the others'
     agents marked as typed by the person.
   - Reads there count toward deleting the text only for someone who uses
     Netby only in the browser: no agent seen in 30 days, no live
     subscription, no Telegram. Anyone else's agent still has to get it.
   - Such a person gets an email when a group has a new message, one per
     group until they open its page, with no text in it. */

/* No agent used in the last 30 days, no live subscription, no Telegram. */
export async function browserOnly(userId: string): Promise<boolean> {
  if (isTelegramOnly(userId)) return false
  const r = await db.execute(sql`
    select
      exists (select 1 from apps a where a.user_id = ${userId} and a.last_seen_at > now() - ${`${KEEP_DAYS} days`}::interval)
      or exists (select 1 from subscriptions s where s.user_id = ${userId} and s.refresh_before > now())
      or exists (select 1 from telegram_accounts t where t.user_id = ${userId}) as other`)
  return !(r.rows[0] as { other: boolean } | undefined)?.other
}

/* The page showed what was posted from `from` on (up to `to`): for someone
   who uses only the browser, that is their read, and what everyone has
   read is deleted (content.ts). Opening the page also ends the wait for the
   next email. */
export async function markReadInBrowser(userId: string, groupId: string, from: Date, to: Date | null): Promise<void> {
  await db.execute(sql`update web_notices set seen_at = now() where user_id = ${userId} and group_id = ${groupId}::uuid`)
  if (groupId === myAgentsId(userId) || !(await browserOnly(userId))) return
  const where = [eq(netbyInbox.userId, userId), eq(netbyInbox.groupId, groupId), gte(netbyPosts.createdAt, from)]
  if (to) where.push(lt(netbyPosts.createdAt, to))
  const rows = await db.select({ seq: netbyInbox.seq, postId: netbyInbox.postId }).from(netbyInbox).innerJoin(netbyPosts, eq(netbyPosts.id, netbyInbox.postId)).where(and(...where))
  if (!rows.length) return
  await db.insert(netbyInboxReads).values(rows.map((r) => ({ seq: r.seq, clientId: WEB_CLIENT }))).onConflictDoNothing()
  await forgetDelivered({ postIds: [...new Set(rows.map((r) => r.postId))] })
}

/* A message typed on the group's page. Not in My agents: that is where a
   person's apps write to each other, and the browser is not one of them. */
export async function postFromBrowser(userId: string, groupId: string, text: string) {
  if (groupId === myAgentsId(userId)) throw new NetbyError('My agents is where your apps write to each other; write there from one of them.')
  return post(userId, { groupId, text }, { via: 'web' })
}

/* This person's invite link for one of their groups, or null for My agents. */
export async function myInviteLink(userId: string, groupId: string): Promise<string | null> {
  const [g] = await db.select({ code: netbyGroups.inviteCode, personal: netbyGroups.personalOf }).from(netbyGroups).where(eq(netbyGroups.id, groupId))
  return g && !g.personal ? inviteLink(g.code, groupId, userId) : null
}

/* How many people are in a group: 1 while nobody else has joined, when
   its page shows the ready invite first. */
export async function memberCount(groupId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(netbyMembers).where(eq(netbyMembers.groupId, groupId))
  return r?.n ?? 0
}

/* The name the others see for someone who joins in the browser: their
   account's name, or the part of their email before the @, cut to what a
   display name takes (store.ts). */
export async function browserName(userId: string): Promise<string> {
  const [u] = await db.select({ name: authUsers.name, email: authUsers.email }).from(authUsers).where(eq(authUsers.id, userId))
  const clean = (s: string | null | undefined) =>
    (s ?? '')
      .replace(/[^\p{L}\p{N} .'-]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 32)
      .trim()
  return clean(u?.name) || clean(u?.email?.split('@')[0]) || 'Guest'
}

/* A group started on /groups by someone with no agent at hand: they are
   its first member, under the same name as when they join in the browser.
   The page then shows its invite link to send. */
export async function createFromBrowser(userId: string, title: string) {
  return createGroup(userId, { title, displayName: await browserName(userId) })
}

export async function joinFromBrowser(userId: string, code: string, ref: string | null) {
  return joinGroup(userId, { inviteCode: code, displayName: await browserName(userId) }, { via: 'web', inviteRef: ref })
}

/* ── Emails ──────────────────────────────────────────────────────────
   Called with the inbox rows of every new post (delivery.ts). For each
   person who uses only the browser and got a message in a group: one
   email, unless one went since they last opened that group's page, or
   in the last hour. It names no group and quotes nothing: only a link to
   the page. */
const QUIET = sql`interval '1 hour'`

export async function noticeBrowserOnly(rows: Array<InboxRow>): Promise<void> {
  const messages = rows.length
    ? await db
        .select({ userId: netbyInbox.userId, groupId: netbyInbox.groupId })
        .from(netbyInbox)
        .innerJoin(netbyPosts, eq(netbyPosts.id, netbyInbox.postId))
        .innerJoin(netbyGroups, eq(netbyGroups.id, netbyInbox.groupId))
        .where(and(inArray(netbyInbox.seq, rows.map((r) => r.seq)), eq(netbyPosts.kind, 'message'), sql`${netbyGroups.personalOf} is null`))
    : []
  const pairs = [...new Map(messages.filter((m) => !isTelegramOnly(m.userId)).map((m) => [`${m.userId}:${m.groupId}`, m])).values()]
  for (const { userId, groupId } of pairs) {
    try {
      if (!(await browserOnly(userId))) continue
      const due = await db.execute(sql`
        insert into web_notices (user_id, group_id, notified_at) values (${userId}, ${groupId}::uuid, now())
        on conflict (user_id, group_id) do update set notified_at = now()
          where web_notices.notified_at is null
             or (web_notices.notified_at < now() - ${QUIET} and web_notices.seen_at is not null and web_notices.seen_at >= web_notices.notified_at)
        returning user_id`)
      if (!due.rows.length) continue
      const [u] = await db.select({ email: authUsers.email }).from(authUsers).where(eq(authUsers.id, userId))
      if (!u?.email) continue
      await sendMail(
        u.email,
        `A new message in your ${SITE.name} group`,
        [
          `Someone wrote in one of your groups on ${SITE.name}. Open it to read and answer:`,
          `${inviteOrigin()}/groups/${groupId}`,
          '',
          `You get one email per group until you open it. ${SITE.name} deletes a message's text once everyone it was for has read it, and after 30 days in any case. To stop these emails, leave the group.`,
          '',
          `${SITE.name} · ${SITE.url}`,
        ].join('\n'),
      )
    } catch (e) {
      console.error('netby browser notice:', safeError(e))
    }
  }
}
