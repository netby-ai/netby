/* Checks the server's alerts (src/lib/netby/alerts.ts, docs/netby.md
   «Alerts») against a real Postgres and a stand-in for Telegram's Bot API
   on this machine:

   - what an alert may show: no token, email address, code or id in an
     address;
   - nothing is sent without a chat to send to;
   - the first error goes out at once, repeats are counted and said once
     their window has passed, a notice waits for the hourly summary, and
     an hour holds at most 20 messages;
   - /alerts: only a staff account turns a chat on, anyone else gets the
     unknown-command answer and nothing changes; /alerts off; the bot
     leaving the chat; the command is in no command menu;
   - a refused token request is an alert, without the token.

   DATABASE_URL=postgres://… npx tsx scripts/check-alerts.ts
   (a scratch database, migrated) */
import { randomBytes } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'

process.env.SEAL_KEY ??= randomBytes(32).toString('base64')
process.env.NETBY_DELIVERY_LOOP = 'off'
process.env.TELEGRAM_BOT_TOKEN = '777000:TEST-token-for-the-check'
process.env.MCP_URL = 'https://netby.example/mcp'
process.env.ALERT_TIME_ZONE = 'Asia/Almaty'
delete process.env.ALERT_TELEGRAM_CHAT_IDS

/* ── a stand-in for the Bot API ───────────────────────────────────── */
type Call = { method: string; body: Record<string, unknown> }
const calls: Array<Call> = []
const api = http.createServer((req, res) => {
  const chunks: Array<Buffer> = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const method = req.url!.split('/').pop()!
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as Record<string, unknown>
    calls.push({ method, body })
    res.setHeader('content-type', 'application/json')
    const result = method === 'getMe' ? { id: 777000, is_bot: true, username: 'netby_test_bot' } : method.startsWith('send') ? { message_id: calls.length } : true
    res.end(JSON.stringify({ ok: true, result }))
  })
})
await new Promise<void>((r) => api.listen(0, '127.0.0.1', r))
process.env.TELEGRAM_API_URL = `http://127.0.0.1:${(api.address() as AddressInfo).port}`

const { eq } = await import('drizzle-orm')
const { db } = await import('../src/db')
const { authUsers } = await import('../src/db/auth-schema')
const { telegramAccounts, telegramAlertChats } = await import('../src/db/schema')
const alerts = await import('../src/lib/netby/alerts')
const { handleUpdate, ensureTelegramWebhook } = await import('../src/lib/netby/telegram/bot')
const { forwardToProvider } = await import('../src/lib/auth/issuer')
const { authIssuer } = await import('../src/lib/auth/config')

let failed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) {
    failed++
    if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 800))
  }
}
const settle = () => new Promise((r) => setTimeout(r, 150))
const sends = () => calls.filter((c) => c.method === 'sendMessage')
const sendsTo = (chat: number) => sends().filter((c) => Number(c.body.chat_id) === chat)
const textsTo = (chat: number) => sendsTo(chat).map((c) => String(c.body.text))

/* ── what an alert may show ────────────────────────────────────────── */
console.log('what an alert may show')
{
  check('an email address is hidden', alerts.clean('anna@example.com') === '(hidden)')
  check('a JWT is hidden', alerts.clean('eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEyMyJ9.c2lnbmF0dXJlLXNpZ25hdHVyZQ') === '(token)')
  check('a long random string is hidden', alerts.clean('x'.repeat(10) + randomBytes(32).toString('hex')) === '(hidden)')
  check('a client address is shown', alerts.clean('https://chatgpt.com/oauth/client.json') === 'https://chatgpt.com/oauth/client.json')
  check('odd characters are dropped', alerts.clean('a"b<c>d') === 'a b c d')
  check('a detail loses an email address', !String(alerts.cleanDetail('failed for bob@example.com today')).includes('@'))
  check('/f/<token>/<name> keeps its first part only', alerts.routeOf('/f/abc123token/quote.pdf') === '/f/…')
  check('/join/<code> keeps its first part only', alerts.routeOf('/join/ABCD2345') === '/join/…')
  check('/groups/<id> keeps its first part only', alerts.routeOf('/groups/0b8c1f4e-1111-4222-8333-944445555666') === '/groups/…')
  check('/api/auth/oauth2/token is kept', alerts.routeOf('/api/auth/oauth2/token') === '/api/auth/oauth2/token')
  check('/oauth/token is kept', alerts.routeOf('/oauth/token') === '/oauth/token')
  check('an id after a fixed path is cut', alerts.routeOf('/api/files/8f3a92c1d') === '/api/files/…')
  check('the root', alerts.routeOf('/') === '/')
}

/* ── no chat, no message ───────────────────────────────────────────── */
console.log('where alerts go')
{
  await db.delete(telegramAlertChats)
  alerts.resetAlertsForCheck()
  alerts.alert('server error', { path: '/mcp', status: 500 })
  await settle()
  check('with no chat to send to, nothing is sent', sends().length === 0, sends())
}

const ENV_CHAT = -4242
process.env.ALERT_TELEGRAM_CHAT_IDS = `${ENV_CHAT}, not-a-number`
console.log('how often')
{
  alerts.resetAlertsForCheck()
  const t0 = Date.now()
  alerts.alert('token request refused', { status: 401, error: 'invalid_client', client: 'https://chatgpt.com/oauth/client.json', email: 'anna@example.com' })
  await settle()
  const first = textsTo(ENV_CHAT)
  check('the first error goes out at once, to ALERT_TELEGRAM_CHAT_IDS', first.length === 1, first)
  check('it names the kind, the error and the client', /token request refused/.test(first[0] ?? '') && /invalid_client/.test(first[0] ?? '') && /chatgpt\.com/.test(first[0] ?? ''), first)
  check('it shows the time where the founders are', /Asia\/Almaty/.test(first[0] ?? ''), first)
  check('an email address in a field is not shown', !(first[0] ?? '').includes('anna@'), first)
  for (let i = 0; i < 5; i++) alerts.alert('token request refused', { status: 401, error: 'invalid_client', client: 'https://chatgpt.com/oauth/client.json', email: 'anna@example.com' })
  await settle()
  check('repeats within 15 minutes are not sent one by one', textsTo(ENV_CHAT).length === 1)
  await alerts.flushAlerts(t0 + 10 * 60_000)
  check('not before the window has passed', textsTo(ENV_CHAT).length === 1)
  await alerts.flushAlerts(t0 + 16 * 60_000)
  const summary = textsTo(ENV_CHAT).at(-1) ?? ''
  check('then one message counts them', textsTo(ENV_CHAT).length === 2 && /5 more since/.test(summary), textsTo(ENV_CHAT))
  await alerts.flushAlerts(t0 + 40 * 60_000)
  check('nothing more when nothing more came', textsTo(ENV_CHAT).length === 2)

  alerts.alert('agent token refused', { reason: 'not signed by Netby' }, 'notice')
  alerts.alert('agent token refused', { reason: 'not signed by Netby' }, 'notice')
  await settle()
  check('a notice is not sent at once', textsTo(ENV_CHAT).length === 2)
  await alerts.flushAlerts(Date.now() + 61 * 60_000)
  check('it comes in the hourly summary with its count', /agent token refused: 2 times since/.test(textsTo(ENV_CHAT).at(-1) ?? ''), textsTo(ENV_CHAT))

  alerts.resetAlertsForCheck()
  const before = textsTo(ENV_CHAT).length
  for (let i = 0; i < 30; i++) alerts.alert('server error', { path: `/route-${String.fromCharCode(97 + (i % 26))}${i}`, status: 500 })
  await new Promise((r) => setTimeout(r, 600))
  check('an hour holds at most 20 messages', textsTo(ENV_CHAT).length - before === 20, textsTo(ENV_CHAT).length - before)
}

/* ── /alerts ───────────────────────────────────────────────────────── */
console.log('/alerts')
const run = Date.now() % 1_000_000_000
let updateId = run * 100
const STAFF_TG = 2_000_000 + (run % 900_000) * 10 + 1
const OTHER_TG = STAFF_TG + 1
const LINKED_TG = STAFF_TG + 2
const CHAT = -(STAFF_TG * 10)
const STAFF_USER = `user_staff_${run}`
const PLAIN_USER = `user_plain_${run}`
await db.insert(authUsers).values([
  { id: STAFF_USER, name: 'Staff', email: `staff-${run}@example.com`, staff: true },
  { id: PLAIN_USER, name: 'Plain', email: `plain-${run}@example.com` },
])
await db.insert(telegramAccounts).values([
  { telegramUserId: STAFF_TG, userId: STAFF_USER },
  { telegramUserId: LINKED_TG, userId: PLAIN_USER },
])
let messageId = 1
const person = (id: number) => ({ id, is_bot: false, first_name: `P${id % 10}` })
const command = (from: number, body: string, chat: { id: number; type: 'private' | 'group' }) => {
  const c = body.match(/^\/[a-z@_]+/i)![0]
  return handleUpdate({ update_id: ++updateId, message: { message_id: messageId++, from: person(from), chat, text: body, entities: [{ type: 'bot_command', offset: 0, length: c.length }] } } as never)
}
const group = { id: CHAT, type: 'group' as const }
const rows = async () => db.select().from(telegramAlertChats).where(eq(telegramAlertChats.chatId, CHAT))
{
  process.env.ALERT_TELEGRAM_CHAT_IDS = ''
  await command(OTHER_TG, '/alerts', group)
  check('someone with no Netby account: the unknown-command answer', /I do not know that command/.test(textsTo(CHAT).at(-1) ?? ''), textsTo(CHAT))
  check('and the chat is not turned on', (await rows()).length === 0)
  await command(LINKED_TG, '/alerts', group)
  check('a linked account that is not staff: the same answer', /I do not know that command/.test(textsTo(CHAT).at(-1) ?? ''), textsTo(CHAT))
  check('and still not turned on', (await rows()).length === 0)
  await command(STAFF_TG, '/alerts@netby_test_bot', group)
  check('staff: the chat is turned on', (await rows()).length === 1 && (await rows())[0]!.addedBy === STAFF_USER)
  check('and told what it will get', /now gets Netby server alerts/.test(textsTo(CHAT).at(-1) ?? ''), textsTo(CHAT))
  await command(STAFF_TG, '/alerts', group)
  check('twice is the same', (await rows()).length === 1)

  alerts.resetAlertsForCheck()
  alerts.alert('server error', { method: 'POST', path: '/mcp', status: 502 })
  await settle()
  check('an alert reaches the chat', /server error/.test(textsTo(CHAT).at(-1) ?? '') && /502/.test(textsTo(CHAT).at(-1) ?? ''), textsTo(CHAT))

  await command(LINKED_TG, '/alerts off', group)
  check('a non-staff /alerts off changes nothing', (await rows()).length === 1)
  await command(STAFF_TG, '/alerts off', group)
  check('staff /alerts off turns it off', (await rows()).length === 0)
  alerts.resetAlertsForCheck()
  const n = textsTo(CHAT).length
  alerts.alert('server error', { method: 'GET', path: '/', status: 500 })
  await settle()
  check('and nothing more reaches it', textsTo(CHAT).length === n)

  await command(STAFF_TG, '/alerts', group)
  await handleUpdate({
    update_id: ++updateId,
    my_chat_member: { chat: { id: CHAT, type: 'group' }, from: person(STAFF_TG), old_chat_member: { status: 'member', user: { id: 777000 } }, new_chat_member: { status: 'kicked', user: { id: 777000 } } },
  } as never)
  check('the bot removed from the chat turns it off', (await rows()).length === 0)

  await command(STAFF_TG, '/alerts', { id: STAFF_TG, type: 'private' })
  const own = await db.select().from(telegramAlertChats).where(eq(telegramAlertChats.chatId, STAFF_TG))
  check('staff can turn on their private chat too', own.length === 1)
  await command(OTHER_TG, '/alerts', { id: OTHER_TG, type: 'private' })
  check('anyone else in private: the unknown-command answer', /I do not know that command/.test(textsTo(OTHER_TG).at(-1) ?? ''))
  await db.delete(telegramAlertChats).where(eq(telegramAlertChats.chatId, STAFF_TG))

  ensureTelegramWebhook('https://netby.example/telegram/webhook')
  await new Promise((r) => setTimeout(r, 400))
  const menus = calls.filter((c) => c.method === 'setMyCommands')
  check('the command menus were set', menus.length === 2, menus)
  check('/alerts is in no menu', menus.every((c) => !JSON.stringify(c.body).includes('alerts')))
}

/* ── a refused token request ───────────────────────────────────────── */
console.log('a refused token request')
{
  const ALERT_CHAT = -777
  process.env.ALERT_TELEGRAM_CHAT_IDS = String(ALERT_CHAT)
  alerts.alertChatsChanged()
  alerts.resetAlertsForCheck()
  const secret = `refresh-${randomBytes(16).toString('hex')}`
  const res = await forwardToProvider(
    new Request(`${authIssuer()}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: 'no-such-client', refresh_token: secret }),
    }),
    'token',
  )
  check('the request is refused', res.status >= 400, res.status)
  await settle()
  await alerts.flushAlerts(Date.now() + 2 * 3_600_000)
  const got = textsTo(ALERT_CHAT)
  check('it is an alert, naming the client', got.some((t) => /token request refused/.test(t) && /no-such-client/.test(t)), got)
  check('without the token', got.every((t) => !t.includes(secret)), got)
}

/* ── nothing secret in any alert ───────────────────────────────────── */
{
  const all = sends().map((c) => String(c.body.text)).join('\n')
  check('no alert carries the bot token', !all.includes(process.env.TELEGRAM_BOT_TOKEN!))
  check('no alert carries an email address', !/[\w.-]+@[\w-]+\.[\w.]+/.test(all))
}

await db.delete(authUsers).where(eq(authUsers.id, STAFF_USER))
await db.delete(authUsers).where(eq(authUsers.id, PLAIN_USER))
await db.delete(telegramAccounts).where(eq(telegramAccounts.telegramUserId, STAFF_TG))
await db.delete(telegramAccounts).where(eq(telegramAccounts.telegramUserId, LINKED_TG))
api.close()
console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exit(failed ? 1 : 0)
