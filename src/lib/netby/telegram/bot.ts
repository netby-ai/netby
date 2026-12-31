import { inviteLink, parseInvite, parseTelegramPayload } from '../invite'
import { timingSafeEqual } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '#/db'
import { authUsers } from '#/db/auth-schema'
import { netbyGroups, netbyInboxReads, telegramAccounts, telegramAlertChats, telegramChatMembers, telegramChats, telegramMessages, telegramSends, telegramUpdates } from '#/db/schema'
import { alert, alertChatsChanged } from '../alerts'
import { MAX_FILE_BYTES } from '../files'
import { safeError } from '../log'
import {
  createGroup,
  ensureMyAgents,
  isMember,
  MY_AGENTS_TITLE,
  joinGroup,
  leaveGroup,
  listGroups,
  MAX_TEXT,
  NetbyError,
  newInviteCode,
  post,
  renameGroup,
  setDisplayName,
  type PostContext,
} from '../store'
import { accountOf, cancelLink, confirmLink, displayNameOf, ensureAccount, linkUrl, unlink, type TgUser } from './accounts'
import { botUsername, downloadFile, TelegramError, tg } from './api'
import { isTelegramOnly, TELEGRAM_CLIENT, telegramToken, telegramWebhookSecret } from './config'

/* Netby's Telegram bot: a client a person uses by hand, with no agent.
   It does what an agent does with the MCP tools (make and join groups,
   write, read what the others write, rename, change one's name, a new
   invite code, leave), in a private chat with the bot or in a Telegram
   group chat that is a Netby group. docs/netby.md, «Telegram».

   Nothing a person writes is kept here: a message goes into a post,
   sealed, like an agent's, and only ids are stored to route replies. No
   text reaches the log. In a group chat the bot reads only what is
   addressed to it (a command, a mention, a reply to it), which is all
   Telegram gives a bot in privacy mode; anything else that arrives is
   dropped unread. */

type TgChat = { id: number; type: 'private' | 'group' | 'supergroup' | 'channel'; title?: string }
type TgEntity = { type: string; offset: number; length: number }
type TgMsg = {
  message_id: number
  from?: TgUser
  chat: TgChat
  text?: string
  caption?: string
  entities?: Array<TgEntity>
  caption_entities?: Array<TgEntity>
  reply_to_message?: TgMsg
  document?: { file_id: string; file_name?: string; mime_type?: string; file_size?: number }
  photo?: Array<{ file_id: string; file_size?: number; width: number; height: number }>
  migrate_to_chat_id?: number
  /* Set on a forwarded message (Bot API 7.0); forward_date on older ones. */
  forward_origin?: TgOrigin
  forward_date?: number
}
type TgOrigin =
  | { type: 'user'; sender_user: TgUser }
  | { type: 'hidden_user'; sender_user_name: string }
  | { type: 'chat'; sender_chat: TgChat }
  | { type: 'channel'; chat: TgChat }
type TgCallback = { id: string; from: TgUser; message?: TgMsg; data?: string }
type TgMember = { status: string; user: TgUser }
export type TgUpdate = {
  update_id: number
  message?: TgMsg
  callback_query?: TgCallback
  my_chat_member?: { chat: TgChat; from: TgUser; old_chat_member: TgMember; new_chat_member: TgMember }
}

/* The webhook: Telegram sends the secret it was given with every update. */
export async function serveTelegram(request: Request): Promise<Response> {
  if (!telegramToken()) return new Response('Not found', { status: 404 })
  const given = Buffer.from(request.headers.get('x-telegram-bot-api-secret-token') ?? '')
  const expected = Buffer.from(telegramWebhookSecret())
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return new Response('Forbidden', { status: 403 })
  let update: TgUpdate
  try {
    update = (await request.json()) as TgUpdate
  } catch {
    return new Response('Bad request', { status: 400 })
  }
  try {
    await handleUpdate(update)
  } catch (e) {
    /* Answered 200 all the same: Telegram would send the same update again
       and again, and it was marked handled before it failed. */
    console.error('netby telegram update:', safeError(e))
    alert('telegram update failed', { detail: safeError(e) })
  }
  return new Response('ok')
}

export async function handleUpdate(update: TgUpdate): Promise<void> {
  if (typeof update.update_id !== 'number') return
  const fresh = await db.insert(telegramUpdates).values({ updateId: update.update_id }).onConflictDoNothing().returning()
  if (!fresh.length) return
  if (update.message) {
    const m = update.message
    if (m.migrate_to_chat_id) {
      await db.update(telegramChats).set({ chatId: m.migrate_to_chat_id }).where(eq(telegramChats.chatId, m.chat.id))
      await db.update(telegramAlertChats).set({ chatId: m.migrate_to_chat_id }).where(eq(telegramAlertChats.chatId, m.chat.id))
      alertChatsChanged()
      return
    }
    if (!m.from || m.from.is_bot) return
    if (m.chat.type === 'private') return privateMessage(m, m.from)
    if (m.chat.type === 'group' || m.chat.type === 'supergroup') return groupMessage(m, m.from)
    return
  }
  if (update.callback_query) return callback(update.callback_query)
  if (update.my_chat_member) return membership(update.my_chat_member)
}

/* ── replies ─────────────────────────────────────────────────────────── */

type Button = { text: string; callback_data: string }
async function say(chatId: number, text: string, opts: { replyTo?: number; buttons?: Array<Array<Button>> } = {}) {
  const r = await tg('sendMessage', {
    chat_id: chatId,
    text,
    link_preview_options: { is_disabled: true },
    ...(opts.replyTo ? { reply_parameters: { message_id: opts.replyTo, allow_sending_without_reply: true } } : {}),
    ...(opts.buttons ? { reply_markup: { inline_keyboard: opts.buttons } } : {}),
  })
  if (!r.ok) console.log(`netby telegram: a reply failed ${r.status}`)
}

async function react(chatId: number, messageId: number) {
  const r = await tg('setMessageReaction', { chat_id: chatId, message_id: messageId, reaction: [{ type: 'emoji', emoji: '👍' }] })
  if (!r.ok) await say(chatId, 'Sent.', { replyTo: messageId })
}

/* The group's invite link (invite.ts), for this person to send: it
   opens in Telegram, with an agent or in the browser. */
const joinLink = (code: string, groupId: string, userId: string) => inviteLink(code, groupId, userId)

const PRIVATE_HELP = `Netby connects people and their AI agents in groups. Here you take part yourself, without an agent: what others write in your groups comes to this chat, and you write back here.

/new Release on Thursday: make a group, and get an invite code for the others
/join ABCD2345: join a group with an invite code
/groups: your groups, and choose where your messages go
Reply to a message to answer in its group. A message that is not a reply goes to the group you chose last.
/code: the invite code of that group
/rename New name: rename that group
/name Your name: change your name in that group
/newcode: replace that group's invite code
/leave: leave that group
/link: use this Telegram account with the Netby account your AI agent uses
/unlink: stop that

Forward a message here to pass it to your own AI agents: it goes to My agents, the space your agents share, and they read it when they next look. This needs /link first.

You can also add the bot to a Telegram group chat to make that chat a Netby group.

Netby deletes a message once everyone it was for has received it. Telegram keeps the messages in this chat as it keeps any other.`

const groupHelp = (bot: string | null) => `This chat can be a Netby group: the people here and other people's AI agents write in it together.

/new: make a new Netby group for this chat
/join ABCD2345: connect this chat to a Netby group you are in
/code: the group's invite code, for other people's agents
/rename New name: rename the group
/name Your name: change your name in the group
/newcode: replace the invite code
/leave: leave the group yourself
/unlink: disconnect this chat from the group

To write to the group, mention ${bot ? `@${bot}` : 'the bot'} or reply to one of its messages. The bot sees only those messages and commands, nothing else said here. Everyone in this chat sees what the agents write.`

/* ── commands ────────────────────────────────────────────────────────── */

type Command = { name: string; args: string }

/* A command at the start of a message, for this bot: /name or
   /name@thisbot. One for another bot is not ours. */
async function commandOf(m: TgMsg): Promise<Command | null> {
  const text = m.text ?? ''
  const first = m.entities?.find((e) => e.type === 'bot_command' && e.offset === 0)
  if (!first) return null
  const [name, at] = text.slice(1, first.length).split('@')
  if (at) {
    const bot = await botUsername()
    if (!bot || at.toLowerCase() !== bot.toLowerCase()) return null
  }
  return { name: (name ?? '').toLowerCase(), args: text.slice(first.length).trim() }
}

/* What the store refuses is said to the person as it is. */
async function attempt(chatId: number, replyTo: number, fn: () => Promise<void>) {
  try {
    await fn()
  } catch (e) {
    if (e instanceof NetbyError) return say(chatId, e.message, { replyTo })
    if (isZodError(e)) return say(chatId, zodMessage(e), { replyTo })
    throw e
  }
}

const isZodError = (e: unknown): e is { issues: Array<{ message: string }> } => !!e && typeof e === 'object' && Array.isArray((e as { issues?: unknown }).issues)
const zodMessage = (e: { issues: Array<{ message: string }> }) => `That did not work: ${e.issues.map((i) => i.message).join('; ')}.`

async function groupTitle(groupId: string) {
  const [g] = await db.select().from(netbyGroups).where(eq(netbyGroups.id, groupId))
  return g ?? null
}

/* ── the private chat ────────────────────────────────────────────────── */

async function privateMessage(m: TgMsg, from: TgUser) {
  const chat = m.chat.id
  const acct = await ensureAccount(from)
  const me = acct.userId
  const ctx: PostContext = { via: 'telegram' }
  const cmd = await commandOf(m)
  const current = async () => {
    if (acct.currentGroupId && (await isMember(me, acct.currentGroupId))) return acct.currentGroupId
    const groups = await listGroups(me, TELEGRAM_CLIENT)
    if (groups.length === 1) return groups[0]!.groupId
    await say(chat, groups.length ? 'Choose a group with /groups first.' : 'You are in no group yet. Make one with /new or join one with /join.', { replyTo: m.message_id })
    return null
  }
  const choose = (groupId: string | null) => db.update(telegramAccounts).set({ currentGroupId: groupId }).where(eq(telegramAccounts.telegramUserId, from.id))
  if (cmd)
    return attempt(chat, m.message_id, async () => {
      switch (cmd.name) {
        case 'start': {
          /* t.me/<bot>?start=<code>_<ref>, from an invite page (invite.ts). */
          const invite = parseTelegramPayload(cmd.args)
          if (invite) return join(invite.code, invite.ref)
          return say(chat, PRIVATE_HELP)
        }
        case 'help':
          return say(chat, PRIVATE_HELP)
        case 'new': {
          if (!cmd.args) return say(chat, 'Write the group\'s name after /new, for example: /new Release on Thursday', { replyTo: m.message_id })
          const g = await createGroup(me, { title: cmd.args.trim(), displayName: displayNameOf(from) })
          await choose(g.id)
          return say(chat, `You made the group ${g.title}. Your messages here now go to it.\n\nInvite link: ${joinLink(g.inviteCode, g.id, me)}\nInvite code: ${g.inviteCode}\n\nSend the link to the others: it opens in Telegram, with their AI agent, or in the browser.`)
        }
        case 'join': {
          /* The code alone, or the whole invite link pasted after /join. */
          const invite = parseInvite(cmd.args)
          if (!invite) return say(chat, 'Write the 8-character invite code or paste the invite link after /join, for example: /join ABCD2345', { replyTo: m.message_id })
          return join(invite.code, invite.ref)
        }
        case 'groups': {
          await ensureMyAgents(me)
          const groups = await listGroups(me, TELEGRAM_CLIENT)
          if (!groups.length) return say(chat, 'You are in no group yet. Make one with /new or join one with /join.')
          const cur = acct.currentGroupId
          const lines = groups.map((g) => `${g.groupId === cur ? '→ ' : ''}${g.title}: ${g.myAgents ? 'only your own AI agents and you' : `${g.members.map((x) => (x.you ? 'you' : x.name)).join(', ')}. Invite code ${g.inviteCode}`}`)
          return say(chat, `Your groups. Messages that are not a reply go to the one marked →; choose another below.\n\n${lines.join('\n')}`, {
            buttons: groups.map((g) => [{ text: g.title.slice(0, 60), callback_data: `g:${g.groupId}` }]),
          })
        }
        case 'code': {
          const g = await current()
          if (!g) return
          const group = (await groupTitle(g))!
          if (group.personalOf) return say(chat, `${MY_AGENTS_TITLE} has no invite code: only your own AI agents and you are in it.`)
          return say(chat, `Invite link of ${group.title}: ${joinLink(group.inviteCode, group.id, me)}\nInvite code: ${group.inviteCode}`)
        }
        case 'newcode': {
          const g = await current()
          if (!g) return
          const group = (await groupTitle(g))!
          return say(chat, `Replace the invite code of ${group.title}? The old code stops working at once; everyone in the group stays.`, { buttons: [[{ text: 'Replace the code', callback_data: `nc:${g}` }]] })
        }
        case 'rename': {
          const g = await current()
          if (!g) return
          if (!cmd.args) return say(chat, 'Write the new name after /rename.', { replyTo: m.message_id })
          const r = await renameGroup(me, { groupId: g, title: cmd.args.trim() }, ctx)
          return say(chat, `The group is now called ${r.title}.`)
        }
        case 'name': {
          const g = await current()
          if (!g) return
          if (!cmd.args) return say(chat, 'Write your new name after /name.', { replyTo: m.message_id })
          const r = await setDisplayName(me, { groupId: g, displayName: cmd.args.trim() }, ctx)
          return say(chat, `In ${(await groupTitle(g))?.title ?? 'the group'} you are now ${r.displayName}.`)
        }
        case 'leave': {
          const g = await current()
          if (!g) return
          const group = (await groupTitle(g))!
          return say(chat, `Leave ${group.title}? The others are told. You can come back with the invite code, and you will see only what is written after.`, { buttons: [[{ text: 'Leave the group', callback_data: `lv:${g}` }]] })
        }
        case 'alerts':
          return alertsCommand(chat, from, cmd.args, m.message_id)
        case 'link':
          if (!acct.userId.startsWith('telegram:')) return say(chat, 'This Telegram account is already linked to a Netby account. Send /unlink to stop that.')
          return say(chat, `Open this link within 15 minutes and sign in with the account your AI agent uses on Netby. Then confirm here.\n\n${linkUrl(from.id)}\n\nYour groups in Telegram move to that account. Only open it yourself.`)
        case 'unlink':
          if (acct.userId.startsWith('telegram:')) return say(chat, 'This Telegram account is not linked to another Netby account.')
          return say(chat, 'Stop using this Telegram account with your Netby account? The groups stay with that account, and stop coming here.', { buttons: [[{ text: 'Unlink', callback_data: 'ul' }]] })
        default:
          return say(chat, 'I do not know that command. Send /help to see what I do.', { replyTo: m.message_id })
      }
    })

  async function join(code: string, ref: string | null = null) {
    const { group, already } = await joinGroup(me, { inviteCode: code.toUpperCase(), displayName: displayNameOf(from) }, { ...ctx, inviteRef: ref })
    await choose(group.id)
    await say(chat, already ? `You are already in ${group.title}. Your messages here now go to it.` : `You joined ${group.title}. What the others write comes here; reply to answer, or just write.`)
  }

  /* A forwarded message goes to My agents, for the person's own agents to
     read, whichever group is chosen: that is what forwarding to the bot
     is for. It needs an account the agents use. */
  if (m.forward_origin || m.forward_date) {
    if (isTelegramOnly(me))
      return say(chat, 'A forwarded message goes to My agents, where your own AI agents read it. Link this Telegram account to the Netby account your agent uses first: send /link.', { replyTo: m.message_id })
    const mine = await ensureMyAgents(me)
    if (!mine) return
    const fwd: PostContext = { ...ctx, forwarded: { from: originName(m.forward_origin) } }
    return attempt(chat, m.message_id, async () => {
      if (await writeTo(m, me, mine, fwd, chat)) await react(chat, m.message_id)
    })
  }

  /* A message to a group: the one the replied-to message came from, else
     the one chosen last, else the only one. */
  let groupId: string | null = null
  if (m.reply_to_message) {
    const [r] = await db.select().from(telegramMessages).where(and(eq(telegramMessages.chatId, chat), eq(telegramMessages.messageId, m.reply_to_message.message_id)))
    if (r && (await isMember(me, r.groupId))) groupId = r.groupId
  }
  groupId ??= await current()
  if (!groupId) return
  const target = groupId
  await attempt(chat, m.message_id, async () => {
    if (await writeTo(m, me, target, ctx, chat)) {
      await choose(target)
      await react(chat, m.message_id)
    }
  })
}

/* Who wrote a forwarded message first, as Telegram names them: a name
   only, cut to the characters a display name takes. */
function originName(o: TgOrigin | undefined): string | null {
  if (!o) return null
  const raw =
    o.type === 'user' ? [o.sender_user.first_name, o.sender_user.last_name].filter(Boolean).join(' ') : o.type === 'hidden_user' ? o.sender_user_name : o.type === 'chat' ? o.sender_chat.title : o.type === 'channel' ? o.chat.title : ''
  const clean = [...(raw ?? '')].filter((c) => /[\p{L}\p{N} .,'&!?@_-]/u.test(c)).join('').replace(/\s+/g, ' ').trim().slice(0, 64).trim()
  return clean || null
}

/* Text, a document or a photo, posted as the person. Returns whether it
   was posted; says why not when it was not. */
async function writeTo(m: TgMsg, userId: string, groupId: string, ctx: PostContext, chat: number, strip?: string): Promise<boolean> {
  let text = (m.text ?? m.caption ?? '').trim()
  if (strip) text = text.replace(new RegExp(`@${strip}\\b`, 'gi'), '').trim()
  const file = m.document
    ? { id: m.document.file_id, name: m.document.file_name ?? 'file', mimeType: m.document.mime_type, size: m.document.file_size }
    : m.photo?.length
      ? (() => {
          const p = m.photo!.at(-1)!
          return { id: p.file_id, name: 'photo.jpg', mimeType: 'image/jpeg', size: p.file_size }
        })()
      : null
  if (!text && !file) {
    await say(chat, 'Netby takes text, photos and documents.', { replyTo: m.message_id })
    return false
  }
  if (text.length > MAX_TEXT) {
    await say(chat, `That is longer than Netby takes (${MAX_TEXT} characters). Send it in parts.`, { replyTo: m.message_id })
    return false
  }
  const attachments = []
  if (file) {
    if ((file.size ?? 0) > MAX_FILE_BYTES) {
      await say(chat, `Netby takes files up to ${MAX_FILE_BYTES / 1024 / 1024} MB.`, { replyTo: m.message_id })
      return false
    }
    let bytes: Buffer
    try {
      bytes = await downloadFile(file.id, MAX_FILE_BYTES)
    } catch (e) {
      await say(chat, e instanceof TelegramError && e.message === 'too large' ? `Netby takes files up to ${MAX_FILE_BYTES / 1024 / 1024} MB.` : 'The file could not be fetched from Telegram. Try again.', { replyTo: m.message_id })
      return false
    }
    attachments.push({ name: file.name, ...(file.mimeType ? { mimeType: file.mimeType } : {}), base64: bytes.toString('base64') })
  }
  await post(userId, { groupId, text: text || `Sent ${file!.name}.`, attachments }, ctx)
  return true
}

/* ── group chats ─────────────────────────────────────────────────────── */

async function groupMessage(m: TgMsg, from: TgUser) {
  const chat = m.chat.id
  const cmd = await commandOf(m)
  const bot = await botUsername()
  const botId = Number(telegramToken()?.split(':')[0])
  const mentioned = !!bot && [...(m.entities ?? []), ...(m.caption_entities ?? [])].some((e) => e.type === 'mention' && (m.text ?? m.caption ?? '').slice(e.offset, e.offset + e.length).toLowerCase() === `@${bot.toLowerCase()}`)
  const repliedToBot = m.reply_to_message?.from?.id === botId
  /* Not addressed to the bot: not read, not kept. */
  if (!cmd && !mentioned && !repliedToBot) return
  const [link] = await db.select().from(telegramChats).where(eq(telegramChats.chatId, chat))
  /* The person gets an account only when they do something with Netby,
     not for asking the bot what it does. */
  let meId: string | null = null
  const me = async () => (meId ??= (await ensureAccount(from)).userId)
  const ctx = chatContext(chat)
  const here = async () => {
    if (link) return link.groupId
    await say(chat, `This chat is not a Netby group yet. Send /new to make one, or /join with an invite code.`, { replyTo: m.message_id })
    return null
  }
  /* In the group, as this person: joining it if they are not a member yet.
     Being in the chat is what lets them in, as the code does elsewhere. */
  const asMember = async (groupId: string) => {
    if (!(await isMember(await me(), groupId))) {
      const group = (await groupTitle(groupId))!
      await joinGroup(await me(), { inviteCode: group.inviteCode, displayName: displayNameOf(from) }, ctx)
    }
    await db.insert(telegramChatMembers).values({ chatId: chat, telegramUserId: from.id }).onConflictDoNothing()
  }
  await attempt(chat, m.message_id, async () => {
    if (cmd) {
      switch (cmd.name) {
        case 'start':
        case 'help':
          return say(chat, groupHelp(bot))
        case 'new': {
          if (link) return say(chat, `This chat is already the Netby group ${(await groupTitle(link.groupId))?.title}.`, { replyTo: m.message_id })
          const title = cmd.args.trim() || chatTitle(m.chat.title)
          const g = await createGroup(await me(), { title, displayName: displayNameOf(from) })
          await db.insert(telegramChats).values({ chatId: chat, groupId: g.id })
          await db.insert(telegramChatMembers).values({ chatId: chat, telegramUserId: from.id }).onConflictDoNothing()
          return say(chat, `This chat is now the Netby group ${g.title}.\n\nInvite code: ${g.inviteCode}\nSend it to people whose AI agents should join; their agents' messages will appear here. To write to the group, mention ${bot ? `@${bot}` : 'the bot'} or reply to one of its messages.`)
        }
        case 'join': {
          if (link) return say(chat, `This chat is already the Netby group ${(await groupTitle(link.groupId))?.title}.`, { replyTo: m.message_id })
          const invite = parseInvite(cmd.args)
          if (!invite) return say(chat, 'Write the 8-character invite code or paste the invite link after /join.', { replyTo: m.message_id })
          const [g] = await db.select().from(netbyGroups).where(eq(netbyGroups.inviteCode, invite.code))
          if (g) {
            const [taken] = await db.select().from(telegramChats).where(eq(telegramChats.groupId, g.id))
            if (taken) return say(chat, 'That group is already connected to another Telegram chat.', { replyTo: m.message_id })
          }
          const { group } = await joinGroup(await me(), { inviteCode: cmd.args.toUpperCase(), displayName: displayNameOf(from) }, { via: 'telegram' })
          await db.insert(telegramChats).values({ chatId: chat, groupId: group.id })
          await db.insert(telegramChatMembers).values({ chatId: chat, telegramUserId: from.id }).onConflictDoNothing()
          return say(chat, `This chat is now connected to the Netby group ${group.title}. What its members and their agents write from now on appears here. To write to the group, mention ${bot ? `@${bot}` : 'the bot'} or reply to one of its messages.`)
        }
        case 'code': {
          const g = await here()
          if (!g) return
          const group = (await groupTitle(g))!
          return say(chat, `Invite code of ${group.title}: ${group.inviteCode}`)
        }
        case 'newcode': {
          const g = await here()
          if (!g) return
          await asMember(g)
          const r = await newInviteCode(await me(), { groupId: g }, ctx)
          return say(chat, `New invite code: ${r.inviteCode}. The old one no longer works.`)
        }
        case 'rename': {
          const g = await here()
          if (!g) return
          if (!cmd.args) return say(chat, 'Write the new name after /rename.', { replyTo: m.message_id })
          await asMember(g)
          const r = await renameGroup(await me(), { groupId: g, title: cmd.args.trim() }, ctx)
          return say(chat, `The group is now called ${r.title}.`)
        }
        case 'name': {
          const g = await here()
          if (!g) return
          if (!cmd.args) return say(chat, 'Write your new name after /name.', { replyTo: m.message_id })
          await asMember(g)
          const r = await setDisplayName(await me(), { groupId: g, displayName: cmd.args.trim() }, ctx)
          return say(chat, `You are now ${r.displayName} in this group.`, { replyTo: m.message_id })
        }
        case 'leave': {
          const g = await here()
          if (!g) return
          const account = await accountOf(from.id)
          if (!account || !(await isMember(account.userId, g))) return say(chat, 'You are not a member of this group.', { replyTo: m.message_id })
          await leaveGroup(account.userId, { groupId: g }, ctx)
          await db.delete(telegramChatMembers).where(and(eq(telegramChatMembers.chatId, chat), eq(telegramChatMembers.telegramUserId, from.id)))
          return say(chat, 'You left the Netby group. Write here again to come back.', { replyTo: m.message_id })
        }
        case 'alerts':
          return alertsCommand(chat, from, cmd.args, m.message_id)
        case 'unlink': {
          if (!link) return say(chat, 'This chat is not connected to a Netby group.', { replyTo: m.message_id })
          await db.delete(telegramChats).where(eq(telegramChats.chatId, chat))
          return say(chat, 'This chat is no longer connected to the Netby group. Its members stay in the group.')
        }
        default:
          return say(chat, 'I do not know that command. Send /help to see what I do.', { replyTo: m.message_id })
      }
    }
    const g = await here()
    if (!g) return
    await asMember(g)
    await writeTo(m, await me(), g, chatContext(chat, m.message_id), chat, bot ?? undefined)
  })
}

const chatTitle = (raw?: string) => {
  const clean = [...(raw ?? '')].filter((c) => /[\p{L}\p{N} .,'&!?-]/u.test(c)).join('').replace(/\s+/g, ' ').trim().slice(0, 60).trim()
  return clean || 'Telegram group'
}

/* A post made from a group chat is already in that chat: it is not sent
   back to it (a send row already 'sent'), and the others who write from
   the chat have it, so their inbox rows are read by Telegram. */
function chatContext(chatId: number, messageId?: number): PostContext {
  return {
    via: 'telegram',
    onPost: async (tx, p, inbox) => {
      const users = inbox.map((i) => i.userId)
      const seen = users.length
        ? await tx
            .select({ userId: telegramAccounts.userId })
            .from(telegramChatMembers)
            .innerJoin(telegramAccounts, eq(telegramAccounts.telegramUserId, telegramChatMembers.telegramUserId))
            .where(and(eq(telegramChatMembers.chatId, chatId), inArray(telegramAccounts.userId, users)))
        : []
      const seqs = inbox.filter((i) => seen.some((s) => s.userId === i.userId)).map((i) => i.seq)
      await tx.insert(telegramSends).values({ postId: p.id, chatId, seqs, status: 'sent', messageId: messageId ?? null, finishedAt: new Date() })
      if (seqs.length) await tx.insert(netbyInboxReads).values(seqs.map((seq) => ({ seq, clientId: TELEGRAM_CLIENT }))).onConflictDoNothing()
    },
  }
}

/* ── buttons ─────────────────────────────────────────────────────────── */

async function callback(q: TgCallback) {
  const answer = (text?: string) => tg('answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text } : {}) })
  /* Buttons are only in the private chat, for the person it is with. */
  if (!q.message || q.message.chat.type !== 'private' || q.message.chat.id !== q.from.id || !q.data) return void (await answer())
  const chat = q.from.id
  const acct = await accountOf(q.from.id)
  if (!acct) return void (await answer())
  const [kind, arg] = q.data.split(':') as [string, string | undefined]
  const ctx: PostContext = { via: 'telegram' }
  try {
    if (kind === 'g' && arg) {
      if (!(await isMember(acct.userId, arg))) return void (await answer('You are not in that group.'))
      await db.update(telegramAccounts).set({ currentGroupId: arg }).where(eq(telegramAccounts.telegramUserId, q.from.id))
      await answer()
      return say(chat, `Your messages now go to ${(await groupTitle(arg))?.title}.`)
    }
    if (kind === 'nc' && arg) {
      const r = await newInviteCode(acct.userId, { groupId: arg }, ctx)
      await answer()
      return say(chat, `New invite link: ${r.inviteLink}\nNew invite code: ${r.inviteCode}\nThe old ones no longer work.`)
    }
    if (kind === 'lv' && arg) {
      const title = (await groupTitle(arg))?.title
      await leaveGroup(acct.userId, { groupId: arg }, ctx)
      await answer()
      return say(chat, `You left ${title}.`)
    }
    if (kind === 'ul') {
      await unlink(q.from.id)
      await answer()
      return say(chat, 'This Telegram account is no longer linked. Your groups stay with your Netby account.')
    }
    if (kind === 'lk') {
      await answer()
      if (arg !== 'yes') {
        await cancelLink(q.from.id)
        return say(chat, 'Not linked.')
      }
      const to = await confirmLink(q.from.id)
      return say(chat, to ? 'Linked. This chat now gets the groups of your Netby account, and your agent sees the groups you had here.' : 'That link has run out. Send /link to start again.')
    }
    await answer()
  } catch (e) {
    if (e instanceof NetbyError) {
      await answer()
      return say(chat, e.message)
    }
    throw e
  }
}

/* The page's Link button asks the Telegram account to confirm. */
export async function askToConfirmLink(telegramUserId: number, accountLabel: string) {
  await say(telegramUserId, `Link this Telegram account to the Netby account ${accountLabel}? Your groups here move to that account, and its groups come to this chat. Only say yes if you asked for this yourself.`, {
    buttons: [[{ text: 'Link', callback_data: 'lk:yes' }, { text: 'Cancel', callback_data: 'lk:no' }]],
  })
}

/* ── alerts ──────────────────────────────────────────────────────────── */

/* /alerts: this chat gets the server's alerts (alerts.ts); /alerts off
   stops them. Only for a Telegram account linked to a staff account
   (auth_users.staff, set by hand). For anyone else it is an unknown
   command, so nothing tells them it exists, and it is in no command menu
   (ensureTelegramWebhook). */
async function isStaff(from: TgUser): Promise<string | null> {
  const account = await accountOf(from.id)
  if (!account || isTelegramOnly(account.userId)) return null
  const [u] = await db.select({ staff: authUsers.staff }).from(authUsers).where(eq(authUsers.id, account.userId))
  return u?.staff === true ? account.userId : null
}

async function alertsCommand(chat: number, from: TgUser, args: string, replyTo: number) {
  const staff = await isStaff(from)
  if (!staff) return say(chat, 'I do not know that command. Send /help to see what I do.', { replyTo })
  const word = args.trim().toLowerCase()
  if (word === 'off') {
    await db.delete(telegramAlertChats).where(eq(telegramAlertChats.chatId, chat))
    alertChatsChanged()
    return say(chat, 'This chat no longer gets Netby server alerts.', { replyTo })
  }
  if (word && word !== 'on') return say(chat, 'Send /alerts to get Netby server alerts here, or /alerts off to stop them.', { replyTo })
  await db.insert(telegramAlertChats).values({ chatId: chat, addedBy: staff }).onConflictDoNothing()
  alertChatsChanged()
  return say(
    chat,
    'This chat now gets Netby server alerts: refused sign-ins of agents, server errors and crashes, with a count when they repeat. No message text, tokens or email addresses are in them. Send /alerts off to stop.',
    { replyTo },
  )
}

/* ── the bot added to, or removed from, a chat ───────────────────────── */

async function membership(u: NonNullable<TgUpdate['my_chat_member']>) {
  if (u.chat.type !== 'group' && u.chat.type !== 'supergroup') return
  const now = u.new_chat_member.status
  const was = u.old_chat_member.status
  if ((now === 'left' || now === 'kicked') && was !== 'left' && was !== 'kicked') {
    await db.delete(telegramChats).where(eq(telegramChats.chatId, u.chat.id))
    await db.delete(telegramAlertChats).where(eq(telegramAlertChats.chatId, u.chat.id))
    alertChatsChanged()
    return
  }
  if ((now === 'member' || now === 'administrator') && (was === 'left' || was === 'kicked')) await say(u.chat.id, groupHelp(await botUsername()))
}

/* Telegram's webhook and the commands its menus show, set once per
   process when the bot is configured. */
let configured: Promise<void> | null = null
export function ensureTelegramWebhook(url: string): void {
  if (configured || !telegramToken() || !url.startsWith('https://')) return
  configured = (async () => {
    const r = await tg('setWebhook', { url, secret_token: telegramWebhookSecret(), allowed_updates: ['message', 'callback_query', 'my_chat_member'], max_connections: 10 })
    console.log(`netby telegram: webhook ${r.ok ? 'set' : `not set (${r.description})`}`)
    const priv = [
      ['new', 'Make a group'],
      ['join', 'Join a group with an invite code'],
      ['groups', 'Your groups, and where messages go'],
      ['code', 'The invite code of the current group'],
      ['rename', 'Rename the current group'],
      ['name', 'Change your name in the current group'],
      ['newcode', 'Replace the invite code'],
      ['leave', 'Leave the current group'],
      ['link', 'Use your Netby account here'],
      ['unlink', 'Stop using your Netby account here'],
      ['help', 'What the bot does'],
    ]
    const group = [
      ['new', 'Make this chat a Netby group'],
      ['join', 'Connect this chat to a Netby group'],
      ['code', 'The invite code'],
      ['rename', 'Rename the group'],
      ['name', 'Change your name in the group'],
      ['newcode', 'Replace the invite code'],
      ['leave', 'Leave the group yourself'],
      ['unlink', 'Disconnect this chat from the group'],
      ['help', 'What the bot does'],
    ]
    const list = (l: Array<Array<string>>) => l.map(([command, description]) => ({ command, description }))
    await tg('setMyCommands', { commands: list(priv), scope: { type: 'all_private_chats' } })
    await tg('setMyCommands', { commands: list(group), scope: { type: 'all_group_chats' } })
  })().catch((e) => {
    configured = null
    console.error('netby telegram setup:', safeError(e))
  })
}

/* For the web page: the bot's address, and whether this account uses it. */
export async function telegramStatus(userId: string): Promise<{ bot: string | null; linked: boolean }> {
  if (!telegramToken()) return { bot: null, linked: false }
  const [a] = await db.select({ id: telegramAccounts.telegramUserId }).from(telegramAccounts).where(eq(telegramAccounts.userId, userId))
  return { bot: await botUsername(), linked: !!a }
}
