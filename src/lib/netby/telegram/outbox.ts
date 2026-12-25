import { and, asc, eq, gt, inArray, lt, sql } from 'drizzle-orm'
import { db } from '#/db'
import { netbyFiles, netbyGroups, netbyInbox, netbyInboxReads, netbyMembers, netbyPosts, netbySubscriptions, telegramAccounts, telegramChatMembers, telegramChats, telegramMessages, telegramSends, telegramUpdates } from '#/db/schema'
import { appName } from '../apps'
import { contentOf, forgetDelivered, GONE_NOTE, openName, recordDownload } from '../content'
import { fileBytes } from '../files'
import { safeError } from '../log'
import { alert } from '../alerts'
import { sendDocument, tg, type TgMessage } from './api'
import { TELEGRAM_CLIENT, telegramEnabled } from './config'

/* From a member's inbox to Telegram (docs/netby.md, «Telegram»).

   Every inbox row of a person with a Telegram account becomes a message
   in their private chat with the bot, and every post in a group linked
   to a Telegram group chat becomes one message in that chat; the people
   who write from that chat get it there and not a second time in private.
   The text is opened from the sealed post at the moment it is sent and
   never stored here. Once Telegram has it, the inbox rows it carried
   count as read by the app 'telegram'; Netby deletes the text once every
   app the person uses has it (content.ts), and the files count as
   downloaded for people with no agent app. Retries as webhooks do: 5 seconds, 30 seconds, 2 minutes,
   10 minutes, then given up. */

const MAX_ATTEMPTS = 5
const BACKOFF_MS = [5_000, 30_000, 120_000, 600_000]
const LEASE_MS = 60_000
const MAX_MESSAGE = 4096

type InboxRow = { seq: number; userId: string; groupId: string }

/* Called with the inbox rows a write made, after it committed. */
export async function enqueueTelegram(rows: Array<InboxRow>): Promise<boolean> {
  if (!rows.length) return false
  const items = await db
    .select({ seq: netbyInbox.seq, userId: netbyInbox.userId, groupId: netbyInbox.groupId, postId: netbyInbox.postId })
    .from(netbyInbox)
    .where(inArray(netbyInbox.seq, rows.map((r) => r.seq)))
  if (!items.length) return false
  const groupIds = [...new Set(items.map((i) => i.groupId))]
  const accounts = await db.select().from(telegramAccounts).where(inArray(telegramAccounts.userId, [...new Set(items.map((i) => i.userId))]))
  const chats = await db.select().from(telegramChats).where(inArray(telegramChats.groupId, groupIds))
  if (!accounts.length && !chats.length) return false
  const chatOf = new Map(chats.map((c) => [c.groupId, c.chatId]))
  const inChat = new Set(
    chats.length
      ? (await db.select().from(telegramChatMembers).where(inArray(telegramChatMembers.chatId, chats.map((c) => c.chatId)))).map((m) => `${m.chatId}:${m.telegramUserId}`)
      : [],
  )
  const accountOf = new Map(accounts.map((a) => [a.userId, a]))
  /* Rows Telegram already has: a message the person wrote or forwarded
     in Telegram into My agents (store.ts), marked read by it when posted. */
  const had = new Set(
    accounts.length
      ? (await db.select({ seq: netbyInboxReads.seq }).from(netbyInboxReads).where(and(inArray(netbyInboxReads.seq, items.map((i) => i.seq)), eq(netbyInboxReads.clientId, TELEGRAM_CLIENT)))).map((r) => r.seq)
      : [],
  )
  const postIds = [...new Set(items.map((i) => i.postId))]
  const already = new Set(
    chats.length
      ? (await db.select({ postId: telegramSends.postId, chatId: telegramSends.chatId }).from(telegramSends).where(inArray(telegramSends.postId, postIds))).map((s) => `${s.postId}:${s.chatId}`)
      : [],
  )
  const values: Array<typeof telegramSends.$inferInsert> = []
  const toChat = new Map<string, { postId: string; chatId: number; seqs: Array<number> }>()
  for (const i of items) {
    const chatId = chatOf.get(i.groupId)
    const account = accountOf.get(i.userId)
    const seenInChat = chatId !== undefined && !!account && inChat.has(`${chatId}:${account.telegramUserId}`)
    if (chatId !== undefined && !already.has(`${i.postId}:${chatId}`)) {
      const s = toChat.get(i.postId) ?? { postId: i.postId, chatId, seqs: [] }
      if (seenInChat) s.seqs.push(i.seq)
      toChat.set(i.postId, s)
    }
    if (account && !seenInChat && !had.has(i.seq)) values.push({ postId: i.postId, chatId: account.telegramUserId, seqs: [i.seq] })
  }
  values.push(...toChat.values())
  if (!values.length) return false
  await db.insert(telegramSends).values(values)
  return true
}

/* Claims due sends (a lease, as for webhooks) and sends them, one chat's
   in order, chats side by side. Returns how many it tried. */
export async function drainTelegram(limit = 20): Promise<number> {
  const claimed = await db.execute<{ id: string }>(sql`
    update telegram_sends set next_attempt_at = now() + ${`${LEASE_MS} milliseconds`}::interval, attempts = attempts + 1
    where id in (
      select id from telegram_sends where status = 'pending' and next_attempt_at <= now()
      order by created_at limit ${limit} for update skip locked)
    returning id`)
  const ids = claimed.rows.map((r) => r.id)
  if (!ids.length) return 0
  const rows = await db.select().from(telegramSends).where(inArray(telegramSends.id, ids)).orderBy(asc(telegramSends.createdAt))
  const byChat = new Map<number, Array<typeof rows[number]>>()
  for (const r of rows) byChat.set(r.chatId, [...(byChat.get(r.chatId) ?? []), r])
  await Promise.all(
    [...byChat.values()].map(async (list) => {
      for (const s of list)
        await attempt(s).catch((e) => {
          console.error('netby telegram send:', safeError(e))
          alert('telegram send failed', { detail: safeError(e) })
        })
    }),
  )
  return rows.length
}

type Send = typeof telegramSends.$inferSelect
type Failure = { status: number; description: string; retryAfter?: number }

async function attempt(s: Send): Promise<void> {
  if (!telegramEnabled()) return finish(s, 'abandoned', 'off')
  const [p] = await db.select().from(netbyPosts).where(eq(netbyPosts.id, s.postId))
  if (!p) return finish(s, 'abandoned', 'gone')
  const [group] = await db.select({ title: netbyGroups.title, personalOf: netbyGroups.personalOf }).from(netbyGroups).where(eq(netbyGroups.id, p.groupId))
  const names = new Map((await db.select().from(netbyMembers).where(eq(netbyMembers.groupId, p.groupId))).map((m) => [m.userId, m.displayName]))
  const message = render(p, { names, groupTitle: group?.title ?? 'A group', groupChat: s.chatId < 0, myAgents: !!group?.personalOf })
  let messageId = s.messageId
  if (messageId == null) {
    const r = await tg<TgMessage>('sendMessage', { chat_id: s.chatId, text: message.text, entities: message.entities, link_preview_options: { is_disabled: true } })
    if (!r.ok) return failed(s, r)
    messageId = r.result.message_id
    await db.update(telegramSends).set({ messageId }).where(eq(telegramSends.id, s.id))
    await db.insert(telegramMessages).values({ chatId: s.chatId, messageId, groupId: p.groupId, postId: p.id }).onConflictDoNothing()
  }
  const users = s.seqs.length ? (await db.select({ userId: netbyInbox.userId }).from(netbyInbox).where(inArray(netbyInbox.seq, s.seqs))).map((r) => r.userId) : []
  /* A file counts as downloaded by Telegram only for people with no agent
     app that will come for it (a live subscription): theirs downloads it
     itself, and the file is kept until it has (content.ts, forgetFiles). */
  const withAgent = new Set(
    users.length
      ? (await db.select({ userId: netbySubscriptions.userId }).from(netbySubscriptions).where(and(inArray(netbySubscriptions.userId, users), gt(netbySubscriptions.refreshBefore, new Date())))).map((r) => r.userId)
      : [],
  )
  if (p.kind === 'message') {
    const files = await db.select().from(netbyFiles).where(eq(netbyFiles.postId, p.id)).orderBy(asc(netbyFiles.createdAt))
    for (const [n, f] of files.entries()) {
      if (n < s.filesSent || f.deletedAt) continue
      let bytes: Buffer
      try {
        bytes = await fileBytes(f)
      } catch (e) {
        console.error('netby telegram send: a file could not be read:', safeError(e))
        return failed(s, { status: 0, description: 'file unreadable' })
      }
      const r = await sendDocument(s.chatId, { name: openName(f.name), mimeType: f.mimeType, bytes }, { reply_parameters: { message_id: messageId, allow_sending_without_reply: true } })
      if (!r.ok) return failed(s, r)
      await db.insert(telegramMessages).values({ chatId: s.chatId, messageId: r.result.message_id, groupId: p.groupId, postId: p.id }).onConflictDoNothing()
      for (const u of users) if (!withAgent.has(u)) await recordDownload(f.id, u)
      await db.update(telegramSends).set({ filesSent: n + 1 }).where(eq(telegramSends.id, s.id))
    }
  }
  if (s.seqs.length) await db.insert(netbyInboxReads).values(s.seqs.map((seq) => ({ seq, clientId: TELEGRAM_CLIENT }))).onConflictDoNothing()
  await finish(s, 'sent', null)
  await forgetDelivered({ postIds: [p.id] })
  console.log('netby telegram: sent', JSON.stringify({ attempt: s.attempts, sincePost: Date.now() - p.createdAt.getTime() }))
}

async function finish(s: Send, status: 'sent' | 'abandoned', error: string | null) {
  await db.update(telegramSends).set({ status, lastError: error, finishedAt: new Date() }).where(eq(telegramSends.id, s.id))
}

/* 403: the person blocked the bot, or the bot is no longer in the chat.
   400 for a chat Telegram does not know. Neither gets better by trying. */
async function failed(s: Send, r: Failure) {
  const category = r.status === 403 ? 'blocked' : r.status === 429 ? 'rate limited' : r.status === 0 ? r.description : `HTTP ${r.status}`
  console.log(`netby telegram: failed ${category}`, JSON.stringify({ attempt: s.attempts }))
  const final = r.status === 403 || (r.status === 400 && /chat not found|PEER_ID_INVALID|user is deactivated/i.test(r.description)) || s.attempts >= MAX_ATTEMPTS
  if (final) return finish(s, 'abandoned', category)
  const wait = r.status === 429 && r.retryAfter ? r.retryAfter * 1000 : BACKOFF_MS[s.attempts - 1]!
  await db.update(telegramSends).set({ lastError: category, nextAttemptAt: new Date(Date.now() + wait) }).where(eq(telegramSends.id, s.id))
}

type Entity = { type: 'bold' | 'italic'; offset: number; length: number }

/* What a post looks like in Telegram: a bold first line with who wrote
   it (and, in a private chat, which group), then the text. An agent's
   message says it is the agent's; one typed in Telegram is the person's.
   In My agents, where every writer is the person, it names their app.
   Plain text with entities, so nothing in it is read as markup. */
export function render(
  p: Pick<typeof netbyPosts.$inferSelect, 'kind' | 'authorId' | 'body' | 'via' | 'deliveredAt' | 'contentDeletedAt'> & { clientId?: string | null },
  ctx: { names: Map<string, string>; groupTitle: string; groupChat: boolean; myAgents?: boolean },
): { text: string; entities: Array<Entity> } {
  const who = p.authorId ? (ctx.names.get(p.authorId) ?? 'A former member') : 'Netby'
  const body = p.body as Record<string, string | undefined>
  const where = ctx.groupChat ? '' : `${ctx.groupTitle}: `
  const line = (text: string): { text: string; entities: Array<Entity> } => ({ text: `${where}${text}`, entities: [{ type: 'italic', offset: 0, length: `${where}${text}`.length }] })
  switch (p.kind) {
    case 'joined':
      return line(`${who} joined the group.`)
    case 'left':
      return line(`${body.name ?? who} left the group.`)
    case 'named':
      return line(`${body.from} is now called ${body.to}.`)
    case 'renamed':
      return line(`${who} renamed the group from ${body.from} to ${body.to}.`)
    case 'recoded':
      return line(`${who} made a new invite code; the old one no longer works.`)
  }
  const head = ctx.myAgents ? `${where}Your ${appName(p.clientId ?? (p.via === 'telegram' ? TELEGRAM_CLIENT : null))}` : `${where}${p.kind === 'message' && p.via === 'telegram' ? who : `${who}'s agent`}`
  const c = contentOf(p)
  let text: string
  if ('gone' in c) text = GONE_NOTE[c.gone]
  else if (p.kind === 'message') text = (c.content as { text?: string } | null)?.text ?? ''
  else text = 'An older kind of message that Telegram cannot show.'
  const full = `${head}\n${text}`
  return { text: full.length > MAX_MESSAGE ? `${full.slice(0, MAX_MESSAGE - 1)}…` : full, entities: [{ type: 'bold', offset: 0, length: head.length }] }
}

/* Ids kept only to route replies (30 days) and handled update ids (a
   day). Called from the delivery loop's prune. */
export async function pruneTelegram(): Promise<void> {
  await db.delete(telegramMessages).where(lt(telegramMessages.createdAt, new Date(Date.now() - 30 * 86_400_000)))
  await db.delete(telegramUpdates).where(lt(telegramUpdates.createdAt, new Date(Date.now() - 86_400_000)))
  await db.delete(telegramSends).where(and(inArray(telegramSends.status, ['sent', 'abandoned']), lt(telegramSends.createdAt, new Date(Date.now() - 7 * 86_400_000))))
}
