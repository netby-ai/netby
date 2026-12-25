import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '#/db'
import { netbyFileDownloads, netbyFiles, netbyGroups, netbyInbox, netbyMembers, netbyPosts, telegramAccounts } from '#/db/schema'
import { sign, verify } from '#/lib/seal'
import { netbyResourceUrl, sealKey } from '../config'
import { forgetDelivered } from '../content'
import { isTelegramOnly, telegramUserIdOf } from './config'

/* Telegram accounts and the Netby accounts they act for.

   Someone who starts the bot is a Netby member at once, with no sign-up:
   their account is `telegram:<id>`. To use Telegram as one more client of
   an account they already have (the one their agent signs in with), they
   link the two (/link): the bot gives a link to netby.ai, they sign in
   there and press Link, and confirm in Telegram. Then the Telegram-only
   account is merged into theirs: its groups, posts and inbox move over. */

export type TgUser = { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string }

export async function ensureAccount(from: TgUser) {
  await db.insert(telegramAccounts).values({ telegramUserId: from.id, userId: telegramUserIdOf(from.id) }).onConflictDoNothing()
  const [a] = await db.select().from(telegramAccounts).where(eq(telegramAccounts.telegramUserId, from.id))
  return a!
}

export async function accountOf(telegramUserId: number) {
  const [a] = await db.select().from(telegramAccounts).where(eq(telegramAccounts.telegramUserId, telegramUserId))
  return a ?? null
}

/* A Telegram name as a Netby display name: the characters Netby takes
   (store.ts), at most 32. */
export function displayNameOf(from: TgUser): string {
  const raw = [from.first_name, from.last_name].filter(Boolean).join(' ')
  const clean = [...raw]
    .filter((c) => /[\p{L}\p{N} .'-]/u.test(c))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32)
    .trim()
  return clean || 'Telegram member'
}

/* The link /link gives: a signed token naming the Telegram account, good
   for 15 minutes. Opening it only lets someone ask for the link; the
   Telegram account's owner still confirms it in Telegram. */
const linkKey = () => `telegram-link:${sealKey()}`
const LINK_MINUTES = 15

export function linkUrl(telegramUserId: number): string {
  const t = sign(linkKey(), { tg: telegramUserId, exp: Date.now() + LINK_MINUTES * 60_000 })
  return new URL(`/telegram/link?t=${encodeURIComponent(t)}`, netbyResourceUrl().origin).href
}

export function linkToken(token: string | null): number | null {
  const p = verify<{ tg?: unknown; exp?: unknown }>(linkKey(), token)
  if (!p || typeof p.tg !== 'number' || typeof p.exp !== 'number' || p.exp < Date.now()) return null
  return p.tg
}

/* The page's Link: wait for the Telegram account's yes. */
export async function requestLink(telegramUserId: number, userId: string): Promise<'asked' | 'linked-here' | 'linked-elsewhere' | 'taken' | 'no-account'> {
  const a = await accountOf(telegramUserId)
  if (!a) return 'no-account'
  if (a.userId === userId) return 'linked-here'
  if (!isTelegramOnly(a.userId)) return 'linked-elsewhere'
  const [other] = await db.select().from(telegramAccounts).where(eq(telegramAccounts.userId, userId))
  if (other) return 'taken'
  await db
    .update(telegramAccounts)
    .set({ pendingUserId: userId, pendingUntil: new Date(Date.now() + LINK_MINUTES * 60_000) })
    .where(eq(telegramAccounts.telegramUserId, telegramUserId))
  return 'asked'
}

/* The Telegram account's yes: merge it into the account that asked. */
export async function confirmLink(telegramUserId: number): Promise<string | null> {
  const a = await accountOf(telegramUserId)
  if (!a?.pendingUserId || !a.pendingUntil || a.pendingUntil < new Date() || !isTelegramOnly(a.userId)) return null
  const to = a.pendingUserId
  const [other] = await db.select().from(telegramAccounts).where(eq(telegramAccounts.userId, to))
  if (other) return null
  const groups = await mergeAccount(a.userId, to, async (tx) => {
    await tx.update(telegramAccounts).set({ userId: to, pendingUserId: null, pendingUntil: null }).where(eq(telegramAccounts.telegramUserId, telegramUserId))
  })
  for (const g of groups) await forgetDelivered({ groupId: g })
  return to
}

export async function cancelLink(telegramUserId: number) {
  await db.update(telegramAccounts).set({ pendingUserId: null, pendingUntil: null }).where(eq(telegramAccounts.telegramUserId, telegramUserId))
}

/* Back to a Telegram-only account. The groups stay with the account it
   was linked to; Telegram stops receiving them. */
export async function unlink(telegramUserId: number) {
  await db
    .update(telegramAccounts)
    .set({ userId: telegramUserIdOf(telegramUserId), currentGroupId: null, pendingUserId: null, pendingUntil: null })
    .where(eq(telegramAccounts.telegramUserId, telegramUserId))
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/* Everything of `from` becomes `to`'s. In a group they are both in, `to`
   stays the member: `from`'s membership and inbox there go, and what
   `from` wrote there is shown under `to`'s name. Returns the groups
   touched. */
export async function mergeAccount(from: string, to: string, more?: (tx: Tx) => Promise<void>): Promise<Array<string>> {
  return db.transaction(async (tx) => {
    const mine = (await tx.select({ groupId: netbyMembers.groupId }).from(netbyMembers).where(eq(netbyMembers.userId, from))).map((m) => m.groupId)
    const shared = mine.length
      ? (await tx.select({ groupId: netbyMembers.groupId }).from(netbyMembers).where(and(eq(netbyMembers.userId, to), inArray(netbyMembers.groupId, mine)))).map((m) => m.groupId)
      : []
    if (shared.length) {
      await tx.delete(netbyInbox).where(and(eq(netbyInbox.userId, from), inArray(netbyInbox.groupId, shared)))
      await tx.delete(netbyMembers).where(and(eq(netbyMembers.userId, from), inArray(netbyMembers.groupId, shared)))
    }
    await tx.update(netbyPosts).set({ authorId: to }).where(eq(netbyPosts.authorId, from))
    /* What `from` wrote was in `to`'s inbox: one's own posts never are,
       but in My agents, where they are the point (store.ts). */
    await tx.execute(sql`delete from inbox i using posts p, groups g where i.post_id = p.id and g.id = p.group_id and g.personal_of is null and i.user_id = ${to} and p.author_id = ${to}`)
    await tx.update(netbyMembers).set({ userId: to }).where(eq(netbyMembers.userId, from))
    await tx.update(netbyMembers).set({ invitedBy: to }).where(eq(netbyMembers.invitedBy, from))
    await tx.update(netbyInbox).set({ userId: to }).where(eq(netbyInbox.userId, from))
    await tx.update(netbyFiles).set({ uploaderId: to }).where(eq(netbyFiles.uploaderId, from))
    await tx.execute(sql`insert into file_downloads (file_id, user_id, downloaded_at) select file_id, ${to}, downloaded_at from file_downloads where user_id = ${from} on conflict do nothing`)
    await tx.delete(netbyFileDownloads).where(eq(netbyFileDownloads.userId, from))
    await tx.update(netbyGroups).set({ createdBy: to }).where(eq(netbyGroups.createdBy, from))
    await more?.(tx)
    return mine
  })
}
