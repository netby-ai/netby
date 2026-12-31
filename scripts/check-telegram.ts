/* Checks Netby's Telegram bot (src/lib/netby/telegram/, docs/netby.md
   «Telegram») against a real Postgres and a stand-in for Telegram's Bot
   API on this machine:

   - the webhook's secret;
   - the private chat: /new, /start with an invite code, writing, replies
     routed to their group, choosing a group, leaving;
   - what agents see: a message typed in Telegram is marked byHand;
   - delivery to Telegram: a private chat per person, or one message in a
     linked group chat for the people who write from it, marked read by
     the app 'telegram' and then deleted from Netby like any message;
   - group chats: /new, writing by mention or reply, nothing else read,
     a post from the chat not sent back to it, the chat moving to a
     supergroup, the bot removed;
   - files both ways;
   - linking to a Netby account: the page, the yes in Telegram, the merge;
   - retries and giving up;
   - nothing anyone wrote in the log or in the Telegram tables.

   DATABASE_URL=postgres://… npx tsx scripts/check-telegram.ts
   (a scratch database, migrated) */
import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.SEAL_KEY ??= randomBytes(32).toString('base64')
process.env.NETBY_FILES_DIR = mkdtempSync(join(tmpdir(), 'netby-tg-files-'))
process.env.NETBY_DELIVERY_LOOP = 'off'
process.env.TELEGRAM_BOT_TOKEN = '777000:TEST-token-for-the-check'
process.env.MCP_URL = 'https://netby.example/mcp'

/* Everything logged, to check no one's words are in it. */
const logged: Array<string> = []
for (const k of ['log', 'warn', 'error'] as const) {
  const orig = console[k].bind(console)
  console[k] = (...a: Array<unknown>) => {
    logged.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
    if (k !== 'log' || !String(a[0]).startsWith('netby telegram: sent')) orig(...a)
  }
}

/* ── a stand-in for the Bot API ───────────────────────────────────── */
type Call = { method: string; body: Record<string, unknown>; raw: string; resultId?: number }
const calls: Array<Call> = []
let nextMessageId = 100
let failNext: Array<{ status: number; description: string; retry_after?: number; chat?: number }> = []
const FILE_BYTES = Buffer.from('a quote from the supplier, as a pdf would be')
const api = http.createServer((req, res) => {
  const chunks: Array<Buffer> = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('latin1')
    if (req.url?.startsWith('/file/bot')) {
      res.end(FILE_BYTES)
      return
    }
    const method = req.url!.split('/').pop()!
    let body: Record<string, unknown> = {}
    if ((req.headers['content-type'] ?? '').includes('json')) body = JSON.parse(raw)
    else for (const m of raw.matchAll(/name="([^"]+)"\r\n\r\n([^\r]*)\r\n/g)) body[m[1]!] = m[2]
    const call: Call = { method, body, raw }
    calls.push(call)
    const i = method.startsWith('send') ? failNext.findIndex((f) => f.chat === undefined || f.chat === Number(body.chat_id)) : -1
    const fail = i >= 0 ? failNext.splice(i, 1)[0] : undefined
    res.setHeader('content-type', 'application/json')
    if (fail) {
      res.statusCode = fail.status
      res.end(JSON.stringify({ ok: false, error_code: fail.status, description: fail.description, ...(fail.retry_after ? { parameters: { retry_after: fail.retry_after } } : {}) }))
      return
    }
    const result =
      method === 'getMe' ? { id: 777000, is_bot: true, username: 'netby_test_bot' }
      : method === 'getFile' ? { file_id: body.file_id, file_size: FILE_BYTES.length, file_path: 'documents/file_1.pdf' }
      : method.startsWith('send') ? { message_id: (call.resultId = nextMessageId++) }
      : true
    res.end(JSON.stringify({ ok: true, result }))
  })
})
await new Promise<void>((r) => api.listen(0, '127.0.0.1', r))
process.env.TELEGRAM_API_URL = `http://127.0.0.1:${(api.address() as AddressInfo).port}`

const { and, eq, sql } = await import('drizzle-orm')
const { db } = await import('../src/db')
const { netbyFileDownloads, netbyFiles, netbyGroups, netbyInbox, netbyInboxReads, netbyMembers, netbyPosts, netbySubscriptions, telegramAccounts, telegramChatMembers, telegramChats, telegramSends } = await import('../src/db/schema')
const store = await import('../src/lib/netby/store')
const { handleUpdate, serveTelegram } = await import('../src/lib/netby/telegram/bot')
const { drainTelegram } = await import('../src/lib/netby/telegram/outbox')
const { telegramWebhookSecret } = await import('../src/lib/netby/telegram/config')
const { linkUrl } = await import('../src/lib/netby/telegram/accounts')
const { serveTelegramLink } = await import('../src/lib/netby/telegram/link-page')
const { askToConfirmLink } = await import('../src/lib/netby/telegram/bot')
const { forgetDelivered } = await import('../src/lib/netby/content')

/* A scratch database: sends left over from an earlier run are not this one's. */
await db.update(telegramSends).set({ status: 'abandoned' }).where(eq(telegramSends.status, 'pending'))

let failed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) {
    failed++
    if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 800))
  }
}

const run = Date.now() % 1_000_000_000
let updateId = run * 100
/* Telegram ids for this run, so a second run on the same database starts clean. */
const ALICE = 1_000_000 + (run % 900_000) * 10 + 1
const BOB = ALICE + 1
const CAROL_TG = ALICE + 2
const DAVE = ALICE + 3
const ERIN = ALICE + 4
const CHAT = -(ALICE * 10)
const CAROL = `user_check_${run}`
const user = (id: number, first: string) => ({ id, is_bot: false, first_name: first })
const people = { [ALICE]: user(ALICE, 'Alice'), [BOB]: user(BOB, 'Bob'), [CAROL_TG]: user(CAROL_TG, 'Carol'), [DAVE]: user(DAVE, 'Dave'), [ERIN]: user(ERIN, 'Erin') }

let messageId = 1
function text(from: number, body: string, extra: Record<string, unknown> = {}) {
  const command = body.match(/^\/[a-z@_]+/i)
  return {
    message_id: messageId++,
    from: people[from],
    chat: { id: from, type: 'private' as const },
    text: body,
    ...(command ? { entities: [{ type: 'bot_command', offset: 0, length: command[0].length }] } : {}),
    ...extra,
  }
}
function inChat(from: number, body: string, extra: Record<string, unknown> = {}) {
  const m = text(from, body, extra)
  const mention = body.indexOf('@netby_test_bot')
  return {
    ...m,
    chat: { id: CHAT, type: 'group' as const, title: 'Family chat' },
    ...(mention >= 0 ? { entities: [...(m.entities ?? []), { type: 'mention', offset: mention, length: 15 }] } : {}),
  }
}
const send = (message: unknown) => handleUpdate({ update_id: ++updateId, message } as never)
const sentTo = (chat: number) => calls.filter((c) => c.method.startsWith('send') && Number(c.body.chat_id) === chat)
const lastTo = (chat: number) => sentTo(chat).at(-1)?.body.text as string | undefined
const { drainsSettled } = await import('../src/lib/netby/delivery')
async function drainAll() {
  await drainsSettled()
  for (let i = 0; i < 10; i++) if (!(await drainTelegram())) break
}
const inboxOf = (userId: string) => store.readInbox(userId, 'client_check', store.readInboxInput.parse({}))

/* ── the webhook ───────────────────────────────────────────────────── */
console.log('webhook')
{
  const req = (secret: string | null, id = ++updateId) =>
    new Request('https://netby.example/telegram/webhook', { method: 'POST', headers: { 'content-type': 'application/json', ...(secret ? { 'x-telegram-bot-api-secret-token': secret } : {}) }, body: JSON.stringify({ update_id: id }) })
  check('no secret: 403', (await serveTelegram(req(null))).status === 403)
  check('a wrong secret: 403', (await serveTelegram(req('x'.repeat(64)))).status === 403)
  check('the secret: 200', (await serveTelegram(req(telegramWebhookSecret()))).status === 200)
  const token = process.env.TELEGRAM_BOT_TOKEN
  delete process.env.TELEGRAM_BOT_TOKEN
  check('no bot configured: 404', (await serveTelegram(req(telegramWebhookSecret()))).status === 404)
  process.env.TELEGRAM_BOT_TOKEN = token
  check('the secret is Telegram-safe', /^[A-Za-z0-9_-]{1,256}$/.test(telegramWebhookSecret()))
}

/* ── the private chat ──────────────────────────────────────────────── */
console.log('private chat')
let dinner = ''
let code = ''
{
  await send(text(ALICE, '/start'))
  check('/start answers with what the bot does', (lastTo(ALICE) ?? '').includes('/new'))
  await send(text(ALICE, '/new Dinner on Friday'))
  const made = lastTo(ALICE) ?? ''
  code = made.match(/Invite code: ([A-Z2-9]{8})/)?.[1] ?? ''
  check('/new makes a group and gives its code and its invite link to netby.ai', !!code && new RegExp(`Invite link: https://netby\\.example/join/${code}\\?by=[0-9a-f]{12}`).test(made), made)
  const [a] = await db.select().from(telegramAccounts).where(eq(telegramAccounts.telegramUserId, ALICE))
  dinner = a!.currentGroupId!
  check('a Telegram-only account, with the new group chosen', a!.userId === `telegram:${ALICE}` && !!dinner)
  const ref = made.match(/\?by=([0-9a-f]{12})/)?.[1] ?? ''
  await send(text(BOB, `/start ${code}_${ref}`))
  check('/start with an invite code and who sent it joins', (lastTo(BOB) ?? '').includes('You joined Dinner on Friday'))
  const [bobIn] = await db.select().from(netbyMembers).where(and(eq(netbyMembers.groupId, dinner), eq(netbyMembers.userId, `telegram:${BOB}`)))
  check('the join records Telegram, and that alice sent the link', bobIn?.joinedVia === 'telegram' && bobIn?.invitedBy === `telegram:${ALICE}`, bobIn)
  await drainAll()
  check('the others are told in their private chat', (lastTo(ALICE) ?? '').includes('Bob joined the group'))

  /* An agent, as ChatGPT or dots would be. */
  await store.joinGroup(CAROL, { inviteCode: code, displayName: 'Carol' })
  await drainAll()
  calls.length = 0
  const agentWords = `agent words ${randomBytes(6).toString('hex')}`
  await store.post(CAROL, { groupId: dinner, text: agentWords })
  await drainAll()
  const toAlice = sentTo(ALICE).at(-1)
  check("an agent's message reaches each person's private chat", lastTo(ALICE)?.endsWith(agentWords) === true && lastTo(BOB)?.endsWith(agentWords) === true, calls)
  check("it says it is the agent's, and which group", (toAlice?.body.text as string).startsWith("Dinner on Friday: Carol's agent\n"))
  check('the first line is bold, as an entity (no markup)', JSON.stringify(toAlice?.body.entities) === JSON.stringify([{ type: 'bold', offset: 0, length: "Dinner on Friday: Carol's agent".length }]) && !toAlice?.body.parse_mode)
  const [p] = await db.select().from(netbyPosts).where(and(eq(netbyPosts.groupId, dinner), eq(netbyPosts.authorId, CAROL), eq(netbyPosts.kind, 'message')))
  check('read by Telegram for both, so Netby deleted the text', !!p?.contentDeletedAt && JSON.stringify(p.body) === '{}', p)
  const reads = await db.select().from(netbyInboxReads).innerJoin(netbyInbox, eq(netbyInbox.seq, netbyInboxReads.seq)).where(eq(netbyInbox.postId, p!.id))
  check("marked read by the app 'telegram'", reads.length === 2 && reads.every((r) => r.inbox_reads.clientId === 'telegram'))

  /* A person writes back, by hand. */
  calls.length = 0
  const bobWords = `bob words ${randomBytes(6).toString('hex')}`
  const bobMessage = text(BOB, bobWords)
  await send(bobMessage)
  check('a plain message goes to the chosen group, with a 👍', calls.some((c) => c.method === 'setMessageReaction' && c.body.message_id === bobMessage.message_id))
  const carolSees = (await inboxOf(CAROL)).find((i) => i.kind === 'message' && 'text' in i && i.text === bobWords) as Record<string, unknown> | undefined
  check('the agent sees it marked byHand, as another person\'s words', carolSees?.byHand === true && carolSees.via === 'telegram' && carolSees.fromAnotherPerson === true, carolSees)
  await drainAll()
  check("in Alice's chat it is Bob's, not an agent's", lastTo(ALICE) === `Dinner on Friday: Bob\n${bobWords}`, lastTo(ALICE))
  const [bp] = await db.select().from(netbyPosts).where(and(eq(netbyPosts.groupId, dinner), eq(netbyPosts.authorId, `telegram:${BOB}`), eq(netbyPosts.kind, 'message')))
  check('stored sealed, and deleted once Alice and the agent had it', bp?.via === 'telegram' && !!bp.contentDeletedAt, bp)

  /* Two groups: a reply goes where the message it answers came from. */
  await send(text(ALICE, '/new Books club'))
  const books = (await db.select().from(telegramAccounts).where(eq(telegramAccounts.telegramUserId, ALICE)))[0]!.currentGroupId!
  calls.length = 0
  await store.post(CAROL, { groupId: dinner, text: 'Which day suits you?' })
  await drainAll()
  const asked = sentTo(ALICE).at(-1)!
  const replyWords = `alice reply ${randomBytes(4).toString('hex')}`
  await send(text(ALICE, replyWords, { reply_to_message: { message_id: asked.resultId, chat: { id: ALICE, type: 'private' } } }))
  const got = (await inboxOf(CAROL)).find((i) => 'text' in i && i.text === replyWords)
  check('a reply goes to the group of the message it answers', got?.groupId === dinner, got)
  const [after] = await db.select().from(telegramAccounts).where(eq(telegramAccounts.telegramUserId, ALICE))
  check('and that group becomes the chosen one', after!.currentGroupId === dinner && books !== dinner)

  /* With no group chosen and two to choose from, nothing is posted. */
  await db.update(telegramAccounts).set({ currentGroupId: null }).where(eq(telegramAccounts.telegramUserId, ALICE))
  const before = (await db.select({ n: sql<number>`count(*)::int` }).from(netbyPosts).where(eq(netbyPosts.authorId, `telegram:${ALICE}`)))[0]!.n
  await send(text(ALICE, 'where does this go'))
  const nowN = (await db.select({ n: sql<number>`count(*)::int` }).from(netbyPosts).where(eq(netbyPosts.authorId, `telegram:${ALICE}`)))[0]!.n
  check('no group chosen: asked to choose, nothing posted', before === nowN && (lastTo(ALICE) ?? '').includes('/groups'))
  await send(text(ALICE, '/groups'))
  const list = sentTo(ALICE).at(-1)!
  check('/groups lists them with a button each', (list.body.reply_markup as { inline_keyboard: Array<unknown> }).inline_keyboard.length === 2)
  await handleUpdate({ update_id: ++updateId, callback_query: { id: 'cb1', from: people[ALICE]!, data: `g:${books}`, message: { message_id: 5, chat: { id: ALICE, type: 'private' } } } })
  check('a button chooses the group', (await db.select().from(telegramAccounts).where(eq(telegramAccounts.telegramUserId, ALICE)))[0]!.currentGroupId === books)
  await handleUpdate({ update_id: ++updateId, callback_query: { id: 'cb2', from: people[BOB]!, data: `g:${books}`, message: { message_id: 5, chat: { id: ALICE, type: 'private' } } } })
  check("someone else's button press does nothing", (await db.select().from(telegramAccounts).where(eq(telegramAccounts.telegramUserId, BOB)))[0]!.currentGroupId === dinner)

  await send(text(ALICE, 'x'.repeat(store.MAX_TEXT + 1)))
  check('too long: refused with the limit', (lastTo(ALICE) ?? '').includes(`${store.MAX_TEXT} characters`))
  await send(text(ALICE, '/rename Book club, March'))
  check('/rename renames the chosen group', (lastTo(ALICE) ?? '').includes('now called Book club, March'))
  await send(text(ALICE, '/join ABC'))
  check('a bad code: told how to write it', (lastTo(ALICE) ?? '').includes('8-character'))
  await send(text(ALICE, '/join ZZZZ2222'))
  check("the store's refusal is said as it is", (lastTo(ALICE) ?? '').includes('No group has this invite code'))
  await send(text(ALICE, `/join https://netby.example/join/${code.toLowerCase()}?by=0123456789ab`))
  check('/join takes a pasted invite link too', (lastTo(ALICE) ?? '').includes('already in'), lastTo(ALICE))

  const dupe = { update_id: ++updateId, message: text(ALICE, '/help') }
  calls.length = 0
  await handleUpdate(dupe as never)
  await handleUpdate(dupe as never)
  check('an update sent twice is handled once', sentTo(ALICE).length === 1)
}

/* ── files ─────────────────────────────────────────────────────────── */
console.log('files')
{
  calls.length = 0
  await db.update(telegramAccounts).set({ currentGroupId: dinner }).where(eq(telegramAccounts.telegramUserId, BOB))
  await send({ ...text(BOB, ''), text: undefined, caption: 'the quote', document: { file_id: 'tgfile1', file_name: 'quote.pdf', mime_type: 'application/pdf', file_size: FILE_BYTES.length } })
  const item = (await inboxOf(CAROL)).find((i) => 'text' in i && i.text === 'the quote') as { files?: Array<{ fileId: string; name: string }> } | undefined
  check('a document from Telegram is sent with the message', item?.files?.[0]?.name === 'quote.pdf', item)
  const [f] = await db.select().from(netbyFiles).where(eq(netbyFiles.id, item!.files![0]!.fileId))
  check('stored sealed like any file', f?.sealed === true && f.size === FILE_BYTES.length)
  calls.length = 0
  await send({ ...text(BOB, ''), text: undefined, document: { file_id: 'big', file_name: 'big.zip', file_size: 11 * 1024 * 1024 } })
  check('over 10 MB: refused before downloading', !calls.some((c) => c.method === 'getFile') && (lastTo(BOB) ?? '').includes('10 MB'))

  await drainAll()
  calls.length = 0
  await store.post(CAROL, { groupId: dinner, text: 'Here is the menu', attachments: [{ name: 'menu.txt', base64: Buffer.from('soup, bread').toString('base64') }] })
  await drainAll()
  const docs = calls.filter((c) => c.method === 'sendDocument')
  check("an agent's file reaches each person's chat as a document", docs.length === 2 && docs.every((d) => d.raw.includes('filename="menu.txt"') && d.raw.includes('soup, bread')), docs.map((d) => d.body))
  const [menu] = await db.select().from(netbyFiles).where(and(eq(netbyFiles.groupId, dinner), eq(netbyFiles.uploaderId, CAROL)))
  const downs = await db.select().from(netbyFileDownloads).where(eq(netbyFileDownloads.fileId, menu!.id))
  check('and counts as downloaded by them', downs.length === 2)
}

/* ── retries ───────────────────────────────────────────────────────── */
console.log('retries')
{
  calls.length = 0
  failNext = [{ status: 429, description: 'Too Many Requests', retry_after: 1 }, { status: 403, description: 'Forbidden: bot was blocked by the user' }]
  await drainAll()
  const posted = await store.post(CAROL, { groupId: dinner, text: 'one more' })
  await drainsSettled()
  await drainTelegram()
  const pending = await db.select().from(telegramSends).where(and(eq(telegramSends.postId, posted.postId), eq(telegramSends.status, 'pending')))
  check('rate limited: tried again after Telegram\'s retry_after', pending.length >= 1 && pending.every((s) => s.lastError === 'rate limited'), pending)
  await new Promise((r) => setTimeout(r, 1100))
  await drainAll()
  const sends = await db.select().from(telegramSends).where(eq(telegramSends.postId, posted.postId))
  check('blocked by the person: given up, not retried', sends.some((s) => s.status === 'abandoned' && s.lastError === 'blocked' && s.attempts === 1), sends)
  check('the one rate limited went on the next try', sends.some((s) => s.status === 'sent' && s.attempts === 2), sends)
  failNext = []
}

/* ── a group chat ──────────────────────────────────────────────────── */
console.log('group chat')
let family = ''
{
  calls.length = 0
  await handleUpdate({ update_id: ++updateId, my_chat_member: { chat: { id: CHAT, type: 'group', title: 'Family chat' }, from: people[ALICE]!, old_chat_member: { status: 'left', user: { id: 777000 } }, new_chat_member: { status: 'member', user: { id: 777000 } } } })
  check('added to a chat: says how it works', (lastTo(CHAT) ?? '').includes('/new'))
  await send(inChat(ALICE, '/new@netby_test_bot'))
  const [link] = await db.select().from(telegramChats).where(eq(telegramChats.chatId, CHAT))
  family = link?.groupId ?? ''
  check("/new makes a group named after the chat", !!family && (lastTo(CHAT) ?? '').includes('Netby group Family chat'))
  await send(inChat(ALICE, '/new@another_bot'))
  check("a command for another bot is not ours", (lastTo(CHAT) ?? '').includes('Netby group Family chat'))

  const before = (await db.select({ n: sql<number>`count(*)::int` }).from(netbyPosts).where(eq(netbyPosts.groupId, family)))[0]!.n
  calls.length = 0
  await send(inChat(DAVE, 'just talking among ourselves'))
  const after = (await db.select({ n: sql<number>`count(*)::int` }).from(netbyPosts).where(eq(netbyPosts.groupId, family)))[0]!.n
  const [daveAccount] = await db.select().from(telegramAccounts).where(eq(telegramAccounts.telegramUserId, DAVE))
  check('a message not addressed to the bot: not read, nothing kept', before === after && !daveAccount && calls.length === 0)

  await send(inChat(ERIN, '/help@netby_test_bot'))
  check('/help in a chat: answered, and no account made for asking', (lastTo(CHAT) ?? '').includes('mention') && !(await db.select().from(telegramAccounts).where(eq(telegramAccounts.telegramUserId, ERIN))).length)

  const daveWords = `dave says ${randomBytes(4).toString('hex')}`
  await send(inChat(DAVE, `@netby_test_bot ${daveWords}`))
  const daveId = `telegram:${DAVE}`
  check('a mention: the person joins the group and writes to it', await store.isMember(daveId, family))
  const [dp] = await db.select().from(netbyPosts).where(and(eq(netbyPosts.groupId, family), eq(netbyPosts.authorId, daveId), eq(netbyPosts.kind, 'message')))
  check('without the mention', !!dp && dp.via === 'telegram')
  await drainAll()
  check('not sent back to the chat it came from', !sentTo(CHAT).some((c) => String(c.body.text).includes(daveWords)))
  check('Alice, who writes from the chat, has it already: read, and deleted', !!(await db.select().from(netbyPosts).where(eq(netbyPosts.id, dp!.id)))[0]!.contentDeletedAt)
  check("and gets no copy in her private chat", !sentTo(ALICE).some((c) => String(c.body.text).includes(daveWords)))

  const [fam] = await db.select().from((await import('../src/db/schema')).netbyGroups).where(eq((await import('../src/db/schema')).netbyGroups.id, family))
  await store.joinGroup(CAROL, { inviteCode: fam!.inviteCode, displayName: 'Carol' })
  await drainAll()
  calls.length = 0
  const agentToChat = `agent to chat ${randomBytes(4).toString('hex')}`
  await store.post(CAROL, { groupId: family, text: agentToChat })
  await drainAll()
  check("an agent's message goes into the chat once", sentTo(CHAT).filter((c) => String(c.body.text).includes(agentToChat)).length === 1 && lastTo(CHAT) === `Carol's agent\n${agentToChat}`, lastTo(CHAT))
  check('and to nobody in private', !sentTo(ALICE).some((c) => String(c.body.text).includes(agentToChat)) && !sentTo(DAVE).length)
  const [ap] = await db.select().from(netbyPosts).where(and(eq(netbyPosts.groupId, family), eq(netbyPosts.authorId, CAROL), eq(netbyPosts.kind, 'message')))
  check('both people in the chat have it: deleted from Netby', !!ap?.contentDeletedAt)

  const botMessage = nextMessageId - 1
  const replyWords = `reply in chat ${randomBytes(4).toString('hex')}`
  await send(inChat(ALICE, replyWords, { reply_to_message: { message_id: botMessage, from: { id: 777000, is_bot: true, first_name: 'Netby' }, chat: { id: CHAT, type: 'group' } } }))
  check('a reply to the bot is written to the group', (await inboxOf(CAROL)).some((i) => 'text' in i && i.text === replyWords))

  await handleUpdate({ update_id: ++updateId, message: { message_id: messageId++, chat: { id: CHAT, type: 'group' }, migrate_to_chat_id: CHAT - 1 } } as never)
  const [moved] = await db.select().from(telegramChats).where(eq(telegramChats.groupId, family))
  const movedMembers = await db.select().from(telegramChatMembers).where(eq(telegramChatMembers.chatId, CHAT - 1))
  check('a chat that becomes a supergroup keeps its group and people', moved?.chatId === CHAT - 1 && movedMembers.length === 2)
  await handleUpdate({ update_id: ++updateId, my_chat_member: { chat: { id: CHAT - 1, type: 'supergroup' }, from: people[ALICE]!, old_chat_member: { status: 'member', user: { id: 777000 } }, new_chat_member: { status: 'kicked', user: { id: 777000 } } } })
  check('the bot removed: the chat is no longer the group; the people stay members', !(await db.select().from(telegramChats).where(eq(telegramChats.groupId, family))).length && (await store.isMember(daveId, family)))
}

/* ── linking to a Netby account ────────────────────────────────────── */
console.log('linking')
{
  /* Carol's own Telegram, used without her account first. */
  await send(text(CAROL_TG, `/start ${code}`))
  await send(text(CAROL_TG, '/new Carol alone'))
  const solo = (await db.select().from(telegramAccounts).where(eq(telegramAccounts.telegramUserId, CAROL_TG)))[0]!.currentGroupId!
  await send(text(CAROL_TG, '/link'))
  const url = (lastTo(CAROL_TG) ?? '').match(/https:\/\/\S+/)?.[0] ?? ''
  check('/link gives a link to netby.ai', url.startsWith('https://netby.example/telegram/link?t='))
  let asked = 0
  const deps = (who: string | null) => ({
    origin: 'https://netby.example',
    browserUser: async () => who,
    label: async () => 'Carol · carol@example.com',
    ask: async (tg: number, label: string) => {
      asked++
      await askToConfirmLink(tg, label)
    },
  })
  const out = await serveTelegramLink(new Request(url), deps(null))
  check('signed out: sent to sign in and back', out.status === 303 && (out.headers.get('location') ?? '').startsWith('/sign-in?redirect_url='))
  const page = await serveTelegramLink(new Request(url), deps(CAROL))
  check('signed in: the page names the account and has a Link button', page.status === 200 && (await page.text()).includes('carol@example.com'))
  const cross = await serveTelegramLink(new Request(url, { method: 'POST', headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'application/x-www-form-urlencoded' }, body: 'link=1' }), deps(CAROL))
  check('a POST from another site: refused', cross.status === 403 && asked === 0)
  const bad = await serveTelegramLink(new Request(url.replace(/t=.{6}/, 't=AAAAAA')), deps(CAROL))
  check('a changed token: refused', bad.status === 410)
  const ok = await serveTelegramLink(new Request(url, { method: 'POST', headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' }, body: 'link=1' }), deps(CAROL))
  check('Link: nothing linked yet, Telegram asked to confirm', ok.status === 200 && asked === 1 && (await db.select().from(telegramAccounts).where(eq(telegramAccounts.telegramUserId, CAROL_TG)))[0]!.userId === `telegram:${CAROL_TG}`)
  check('the question names the account', (lastTo(CAROL_TG) ?? '').includes('carol@example.com'))
  await handleUpdate({ update_id: ++updateId, callback_query: { id: 'cb3', from: people[CAROL_TG]!, data: 'lk:yes', message: { message_id: 9, chat: { id: CAROL_TG, type: 'private' } } } })
  const [linked] = await db.select().from(telegramAccounts).where(eq(telegramAccounts.telegramUserId, CAROL_TG))
  check('the yes in Telegram links it', linked?.userId === CAROL)
  check('her Telegram-only group moved to her account', await store.isMember(CAROL, solo))
  const dinnerMembers = await db.select().from(netbyMembers).where(eq(netbyMembers.groupId, dinner))
  check('a group both were in: one membership left, hers', dinnerMembers.filter((m) => m.userId === CAROL).length === 1 && !dinnerMembers.some((m) => m.userId === `telegram:${CAROL_TG}`))
  calls.length = 0
  await send(text(ALICE, '/groups'))
  await store.post(`telegram:${BOB}`, { groupId: dinner, text: 'for Carol in Telegram too' }, { via: 'telegram' })
  await drainAll()
  check("her account's groups now come to her Telegram", (lastTo(CAROL_TG) ?? '').includes('for Carol in Telegram too'))
  const again = await serveTelegramLink(new Request(linkUrl(BOB), { method: 'POST', headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' }, body: 'link=1' }), deps(CAROL))
  check('one Telegram account per Netby account', again.status === 409)
}

/* ── a person with an agent and Telegram ───────────────────────────── */
console.log('an agent and Telegram')
{
  /* Carol's dots, subscribed to be woken, next to her Telegram. */
  await db.insert(netbySubscriptions).values({ id: `sub_check_${run}`, userId: CAROL, clientId: 'client_dots', url: 'https://hooks.example/netby', name: 'inbox.received', arguments: {}, secretSealed: 'x', refreshBefore: new Date(Date.now() + 3_600_000) })
  const words = `for both apps ${randomBytes(4).toString('hex')}`
  const sent = await store.post(`telegram:${BOB}`, { groupId: dinner, text: words, attachments: [{ name: 'plan.txt', base64: Buffer.from('the plan').toString('base64') }] }, { via: 'telegram' })
  await drainAll()
  const [kept] = await db.select().from(netbyPosts).where(eq(netbyPosts.id, sent.postId))
  check("Telegram has it, dots not yet: the text is kept for dots", sentTo(CAROL_TG).some((c) => String(c.body.text).includes(words)) && !kept!.contentDeletedAt, kept)
  const [plan] = await db.select().from(netbyFiles).where(eq(netbyFiles.postId, sent.postId))
  const got = (await db.select().from(netbyFileDownloads).where(eq(netbyFileDownloads.fileId, plan!.id))).map((d) => d.userId)
  check("the file is kept for Carol's agent; Alice, with Telegram only, has it", !got.includes(CAROL) && got.includes(`telegram:${ALICE}`), got)
  const dots = await store.readInbox(CAROL, 'client_dots', store.readInboxInput.parse({}))
  check('dots then reads the text', dots.some((i) => 'text' in i && i.text === words))
  await forgetDelivered() /* the sweep: a read deletes nothing itself */
  const [gone] = await db.select().from(netbyPosts).where(eq(netbyPosts.id, sent.postId))
  check('and once both apps have it, the sweep deletes it', !!gone!.contentDeletedAt)

  const first = `read by dots before ${randomBytes(4).toString('hex')}`
  failNext = [{ status: 502, description: 'Bad Gateway', chat: CAROL_TG }]
  const second = await store.post(`telegram:${BOB}`, { groupId: dinner, text: first }, { via: 'telegram' })
  await drainAll()
  failNext = []
  await store.readInbox(CAROL, 'client_dots', store.readInboxInput.parse({}))
  check('dots first, Telegram not yet: still kept', !(await db.select().from(netbyPosts).where(eq(netbyPosts.id, second.postId)))[0]!.contentDeletedAt)
  await db.update(telegramSends).set({ nextAttemptAt: new Date() }).where(and(eq(telegramSends.postId, second.postId), eq(telegramSends.chatId, CAROL_TG)))
  await drainAll()
  check('Telegram gets the text, then it is deleted', (lastTo(CAROL_TG) ?? '').includes(first) && !!(await db.select().from(netbyPosts).where(eq(netbyPosts.id, second.postId)))[0]!.contentDeletedAt)

  await db.update(netbySubscriptions).set({ refreshBefore: new Date(Date.now() - 1000) }).where(eq(netbySubscriptions.id, `sub_check_${run}`))
  const lapsed = await store.post(`telegram:${BOB}`, { groupId: dinner, text: 'after dots stopped' }, { via: 'telegram' })
  await drainAll()
  check('a subscription that lapsed is no app in use: Telegram alone is enough', !!(await db.select().from(netbyPosts).where(eq(netbyPosts.id, lapsed.postId)))[0]!.contentDeletedAt)
  await db.delete(netbySubscriptions).where(eq(netbySubscriptions.id, `sub_check_${run}`))
}

/* ── My agents: forwarding to one's own agents ─────────────────────── */
console.log('my agents')
{
  const { noteApp } = await import('../src/lib/netby/apps')
  const claude = 'https://claude.ai/oauth/mcp-oauth-client-metadata'
  calls.length = 0
  await send(text(BOB, 'forwarded words from Bob', { forward_origin: { type: 'user', sender_user: { id: 5, first_name: 'Mark' } }, forward_date: 1 }))
  check('a forward from Telegram alone is not posted; it asks to /link first', (lastTo(BOB) ?? '').includes('/link') && !(await db.select().from(netbyGroups).where(eq(netbyGroups.personalOf, `telegram:${BOB}`))).length)

  /* Carol's account has Claude, which reads when asked. */
  await noteApp(CAROL, claude)
  calls.length = 0
  const words = `forwarded words ${randomBytes(4).toString('hex')}`
  await send(text(CAROL_TG, words, { forward_origin: { type: 'user', sender_user: { id: 6, first_name: 'Mark', last_name: 'Lee <b>' } }, forward_date: 1 }))
  await drainAll()
  const [mine] = await db.select().from(netbyGroups).where(eq(netbyGroups.personalOf, CAROL))
  const [fwd] = mine ? await db.select().from(netbyPosts).where(and(eq(netbyPosts.groupId, mine.id), eq(netbyPosts.kind, 'message'))) : []
  check('a forward from a linked Telegram goes to My agents, marked as from Telegram', !!fwd && fwd.via === 'telegram' && fwd.clientId === 'telegram' && calls.some((c) => c.method === 'setMessageReaction'), fwd)
  check('it is not sent back to Telegram', !sentTo(CAROL_TG).some((c) => String(c.body.text).includes(words)))
  check('it is kept until Claude has it', !!fwd && !fwd.contentDeletedAt)
  const read = await store.readInbox(CAROL, claude, store.readInboxInput.parse({}))
  const item = read.find((i) => i.groupId === mine?.id) as Record<string, unknown> | undefined
  check("Claude reads it: from Telegram, forwarded, with who wrote it first", item?.app === 'Telegram' && item.forwarded === true && item.forwardedFrom === 'Mark Lee b' && item.text === words && item.fromYourOwnApp === true, item)
  await forgetDelivered()
  check('then the sweep deletes it', !!(await db.select().from(netbyPosts).where(eq(netbyPosts.id, fwd!.id)))[0]!.contentDeletedAt)

  calls.length = 0
  const note = `agent note ${randomBytes(4).toString('hex')}`
  await store.post(CAROL, { groupId: mine!.id, text: note }, { clientId: claude })
  await drainAll()
  check('what Claude writes in My agents comes to her Telegram, as from her Claude', (lastTo(CAROL_TG) ?? '').startsWith(`My agents: Your Claude\n${note}`), lastTo(CAROL_TG))
  await send(text(CAROL_TG, '/groups'))
  check('/groups lists My agents, with no invite code', /My agents: only your own AI agents and you\n/.test(lastTo(CAROL_TG) ?? '') || /My agents: only your own AI agents and you$/m.test(lastTo(CAROL_TG) ?? ''), lastTo(CAROL_TG))
  await handleUpdate({ update_id: ++updateId, callback_query: { id: 'cb5', from: people[CAROL_TG]!, data: `g:${mine!.id}`, message: { message_id: 9, chat: { id: CAROL_TG, type: 'private' } } } })
  await send(text(CAROL_TG, '/code'))
  check('/code in My agents: it has none', (lastTo(CAROL_TG) ?? '').includes('has no invite code'), lastTo(CAROL_TG))
  await send(text(CAROL_TG, '/rename Bots'))
  check('/rename in My agents is refused', (lastTo(CAROL_TG) ?? '').includes('My agents is one person'), lastTo(CAROL_TG))
  await send(text(CAROL_TG, 'a plain note to my agents'))
  const plain = await store.readInbox(CAROL, claude, store.readInboxInput.parse({}))
  check('a plain message with My agents chosen goes there too, typed by hand', plain.some((i) => i.groupId === mine!.id && 'text' in i && i.text === 'a plain note to my agents' && !('forwarded' in i)), plain)
}

/* ── leaving ───────────────────────────────────────────────────────── */
console.log('leaving')
{
  await db.update(telegramAccounts).set({ currentGroupId: dinner }).where(eq(telegramAccounts.telegramUserId, BOB))
  await send(text(BOB, '/leave'))
  check('/leave asks first', !!(sentTo(BOB).at(-1)?.body.reply_markup) && (await store.isMember(`telegram:${BOB}`, dinner)))
  await handleUpdate({ update_id: ++updateId, callback_query: { id: 'cb4', from: people[BOB]!, data: `lv:${dinner}`, message: { message_id: 9, chat: { id: BOB, type: 'private' } } } })
  check('and leaves on the button', !(await store.isMember(`telegram:${BOB}`, dinner)))
}

/* ── nothing anyone wrote is kept outside the sealed posts ─────────── */
const log = logged.join('\n')
console.log('what is kept')
{
  const tables = ['telegram_accounts', 'telegram_chats', 'telegram_chat_members', 'telegram_messages', 'telegram_sends', 'telegram_updates']
  let dump = ''
  for (const t of tables) dump += JSON.stringify((await db.execute(sql.raw(`select * from ${t}`))).rows)
  for (const marker of ['forwarded words', 'agent note', 'for both apps', 'read by dots before', 'the plan', 'agent words', 'bob words', 'alice reply', 'dave says', 'agent to chat', 'reply in chat', 'soup, bread', 'the quote'])
    check(`not in the Telegram tables: ${marker}`, !dump.includes(marker))
  for (const marker of ['forwarded words', 'agent note', 'for both apps', 'read by dots before', 'the plan', 'agent words', 'bob words', 'alice reply', 'dave says', 'agent to chat', 'reply in chat', 'soup, bread', 'the quote', process.env.TELEGRAM_BOT_TOKEN!])
    check(`not in the log: ${marker === process.env.TELEGRAM_BOT_TOKEN ? 'the bot token' : marker}`, !log.includes(marker))
}

api.close()
console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exit(failed ? 1 : 0)
