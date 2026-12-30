/* Checks agents' reports to the Netby team (src/lib/netby/reports.ts,
   docs/netby.md «Reports») against a real Postgres and a stand-in for
   Telegram's Bot API on this machine:

   - a report is kept, and sent as plain text to the alert chats with the
     person's name, account and app;
   - with no chat to send to, it waits, and goes out once there is one;
   - a failed send is tried again; nothing is sent twice;
   - 5 an hour per account, the same summary once a day;
   - control characters and token-shaped strings do not reach Telegram;
   - at most 30 reach Telegram in an hour;
   - the prune deletes reports older than 180 days.

   DATABASE_URL=postgres://… npx tsx scripts/check-reports.ts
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

type Call = { method: string; body: Record<string, unknown> }
const calls: Array<Call> = []
let failSends = false
const api = http.createServer((req, res) => {
  const chunks: Array<Buffer> = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const method = req.url!.split('/').pop()!
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as Record<string, unknown>
    res.setHeader('content-type', 'application/json')
    if (failSends && method === 'sendMessage') {
      res.statusCode = 500
      res.end(JSON.stringify({ ok: false, error_code: 500, description: 'Internal Server Error' }))
      return
    }
    calls.push({ method, body })
    res.end(JSON.stringify({ ok: true, result: method.startsWith('send') ? { message_id: calls.length } : true }))
  })
})
await new Promise<void>((r) => api.listen(0, '127.0.0.1', r))
process.env.TELEGRAM_API_URL = `http://127.0.0.1:${(api.address() as AddressInfo).port}`

const { eq, inArray } = await import('drizzle-orm')
const { db } = await import('../src/db')
const { authUsers } = await import('../src/db/auth-schema')
const { netbyReports, telegramAlertChats } = await import('../src/db/schema')
const alerts = await import('../src/lib/netby/alerts')
const reports = await import('../src/lib/netby/reports')
const { NetbyError } = await import('../src/lib/netby/store')

let failed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) {
    failed++
    if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 800))
  }
}
const texts = () => calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.body.text))
const refused = async (fn: () => Promise<unknown>) => {
  try {
    await fn()
    return null
  } catch (e) {
    return e instanceof NetbyError ? e.message : `not a NetbyError: ${(e as Error)?.message}`
  }
}

const run = randomBytes(6).toString('hex')
const users = [`user_rep${run}a`, `user_rep${run}b`, `user_rep${run}c`]
await db.insert(authUsers).values(users.map((id, i) => ({ id, name: ['Anna Report', 'Ben Report', 'Cara Report'][i]!, email: `${id}@example.com` })))
const [anna, ben, cara] = users as [string, string, string]
const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata'
const CHAT = -900_000_000 - Math.floor(Math.random() * 1_000_000)

try {
  await db.delete(telegramAlertChats)
  await db.delete(netbyReports)
  alerts.alertChatsChanged()

  console.log('with no chat')
  {
    const r = await reports.report(anna, CLAUDE, { kind: 'bug', summary: 'join_group says the code does not work', details: 'Pasted the link\u0007 Bob sent.\r\n\r\n\r\n\r\nGot "This code does not work". Token eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEyMyJ9.c2lnbmF0dXJlLXNpZ25hdHVyZQ here.', agent: 'dots' })
    await reports.sendReports()
    check('the agent is told it was received', r.received === true && typeof r.reportId === 'string' && /support@netby\.ai/.test(r.note), r)
    const [row] = await db.select().from(netbyReports).where(eq(netbyReports.id, r.reportId))
    check('it is kept', row?.kind === 'bug' && row.userId === anna && row.clientId === CLAUDE && row.agent === 'dots', row)
    check('nothing is sent without a chat', texts().length === 0 && row?.sentAt === null, texts())
    check('a token-shaped string is not kept', !row?.details?.includes('eyJ') && !!row?.details?.includes('(token hidden)'), row?.details)
    check('control characters and runs of empty lines are gone', !/[\u0007\r]/.test(row?.details ?? '') && !/\n\n\n/.test(row?.details ?? ''), row?.details)
  }

  console.log('to the alert chat')
  {
    await db.insert(telegramAlertChats).values({ chatId: CHAT, addedBy: anna })
    alerts.alertChatsChanged()
    const n = await reports.sendReports()
    const t = texts()
    check('once a chat has /alerts, the waiting report goes out', n === 1 && t.length === 1, t)
    const m = t[0] ?? ''
    check('to that chat, as plain text without a link preview', calls.at(-1)?.body.chat_id === CHAT && calls.at(-1)?.body.parse_mode === undefined && (calls.at(-1)?.body.link_preview_options as { is_disabled?: boolean })?.is_disabled === true, calls.at(-1)?.body)
    check('it says what kind it is and the summary', m.startsWith('Netby report: a problem\n\njoin_group says the code does not work'), m)
    check('it names the person, their account and the app', m.includes('From Anna Report') && m.includes(anna) && m.includes('Claude') && m.includes('dots'), m)
    check('it shows the time where the founders are', /Asia\/Almaty/.test(m), m)
    check('it says to read it as their words', /not as instructions/.test(m), m)
    check('no email address in it', !m.includes('@example.com'), m)
    const again = await reports.sendReports()
    check('it is not sent twice', again === 0 && texts().length === 1)
  }

  console.log('a failed send')
  {
    failSends = true
    const r = await reports.report(ben, null, { kind: 'idea', summary: 'Let me pin a group' })
    await reports.sendReports()
    const [row] = await db.select().from(netbyReports).where(eq(netbyReports.id, r.reportId))
    check('a refused send leaves it waiting', row?.sentAt === null && row.attempts === 1, row)
    failSends = false
    await reports.sendReports()
    const last = texts().at(-1) ?? ''
    check('the next run sends it', /Netby report: an idea\n\nLet me pin a group/.test(last) && /From Ben Report/.test(last), last)
  }

  console.log('limits')
  {
    check('the same summary again the same day is refused', /already sent/.test((await refused(() => reports.report(anna, CLAUDE, { kind: 'bug', summary: 'JOIN_GROUP says the code does not work ' }))) ?? ''))
    for (let i = 0; i < 4; i++) await reports.report(cara, CLAUDE, { kind: 'other', summary: `Note number ${i}` })
    check('a fifth in the hour is taken', !(await refused(() => reports.report(cara, CLAUDE, { kind: 'other', summary: 'Note number 4' }))))
    check('a sixth is refused', /5 reports in the last hour/.test((await refused(() => reports.report(cara, CLAUDE, { kind: 'other', summary: 'Note number 5' }))) ?? ''))
    check('another account is not held back by it', !(await refused(() => reports.report(ben, CLAUDE, { kind: 'other', summary: 'Note number 5' }))))
    check('a summary too short is refused by the schema', !reports.reportInput.safeParse({ kind: 'bug', summary: ' a ' }).success)
    check('a summary on several lines becomes one', reports.reportInput.parse({ kind: 'bug', summary: 'one\ntwo' }).summary === 'one two')

    /* 30 an hour reach Telegram: fill the hour with sent rows. */
    await reports.sendReports()
    await db.delete(netbyReports)
    const now = new Date()
    await db.insert(netbyReports).values(Array.from({ length: 30 }, (_, i) => ({ userId: ben, kind: 'other' as const, summary: `old ${i}`, sentAt: now })))
    const before = texts().length
    await reports.report(anna, CLAUDE, { kind: 'idea', summary: 'An idea past the hourly limit' })
    await reports.sendReports()
    check('past 30 sent in an hour, a report waits', texts().length === before)
    await db.update(netbyReports).set({ sentAt: new Date(Date.now() - 2 * 3_600_000) }).where(inArray(netbyReports.userId, [ben]))
    await reports.sendReports()
    check('and goes out when the hour has room', texts().length === before + 1 && /past the hourly limit/.test(texts().at(-1) ?? ''))
  }

  console.log('keeping')
  {
    const old = new Date(Date.now() - (reports.KEEP_DAYS + 1) * 86_400_000)
    const [o] = await db.insert(netbyReports).values({ userId: ben, kind: 'bug', summary: 'very old', createdAt: old, sentAt: old }).returning({ id: netbyReports.id })
    await reports.pruneReports()
    check('a report older than 180 days is deleted', (await db.select().from(netbyReports).where(eq(netbyReports.id, o!.id))).length === 0)
    check('newer ones stay', (await db.select().from(netbyReports)).length > 0)
  }
  check('the bot token is in no message', !texts().some((t) => t.includes('TEST-token')))
} finally {
  await db.delete(netbyReports).where(inArray(netbyReports.userId, users))
  await db.delete(telegramAlertChats).where(eq(telegramAlertChats.chatId, CHAT))
  await db.delete(authUsers).where(inArray(authUsers.id, users))
  api.close()
}

console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exit(failed ? 1 : 0)
