import { and, count, eq, gt, isNull, lt, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '#/db'
import { authUsers, netbyReports } from '#/db/schema'
import { alertChats, timeOf } from './alerts'
import { appName } from './apps'
import { safeError } from './log'
import { NetbyError } from './store'
import { tg } from './telegram/api'
import { telegramToken } from './telegram/config'

/* Reports: a person's agent tells the Netby team about a problem with
   Netby or an idea for it (report_to_netby), and the team gets it in
   Telegram, in the chats that get server alerts (alerts.ts: /alerts, or
   ALERT_TELEGRAM_CHAT_IDS). docs/netby.md, «Reports».

   Unlike a message in a group, a report is written for the team, so it is
   kept: 180 days, then the prune deletes it. It carries what the agent
   wrote (summary, details), the person's account and the app it came
   from; never anything from a group, which the tool's description tells
   the agent to leave out.

   Limits, so one agent cannot flood the chat: 5 reports an hour and 20 a
   day per account, and the same summary once a day. At most 30 reports
   an hour reach Telegram; the rest wait in the table and go out in the
   next hours (the loop looks every minute). A report not sent within 3
   days, or after 5 failed tries, stays only in the table. */

export const REPORT_KINDS = ['bug', 'idea', 'other'] as const
export type ReportKind = (typeof REPORT_KINDS)[number]

const PER_HOUR = 5
const PER_DAY = 20
const SENT_PER_HOUR = 30
const MAX_ATTEMPTS = 5
const SEND_WITHIN_MS = 3 * 86_400_000
export const KEEP_DAYS = 180

const line = (s: string) => s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()

/* Text as Telegram will show it, as plain text: no control characters
   but line breaks, at most one empty line in a row; a token-shaped string
   is hidden, as in alerts. */
export function plain(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, ' ')
    .replace(/[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g, '(token hidden)')
    .replace(/[A-Za-z0-9_-]{41,}/g, '(hidden)')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export const reportInput = z.object({
  kind: z.enum(REPORT_KINDS).describe('bug: something in Netby does not work or works wrongly. idea: something your user wishes Netby did. other: anything else for the Netby team.'),
  summary: z
    .string()
    .transform(line)
    .pipe(z.string().min(3).max(140))
    .describe('One line for the team, up to 140 characters, in English if you can: what went wrong or what your user wants, e.g. "join_group says the code does not work for a link a friend just sent".'),
  details: z
    .string()
    .max(2000)
    .optional()
    .describe('Up to 2000 characters: what your user did, what they expected, what happened instead (the tool and the error it gave), or why the idea would help them. Leave out what members wrote in groups, invite links and codes, passwords, keys and tokens, and other people\'s personal details.'),
  agent: z
    .string()
    .max(40)
    .optional()
    .describe('The app you run in as your user knows it, e.g. "dots", "Claude Code", "Claude desktop", "ChatGPT".'),
})

export async function report(userId: string, clientId: string | null, args: z.infer<typeof reportInput>) {
  const summary = plain(args.summary)
  const details = args.details ? plain(args.details) || null : null
  const agent = args.agent ? line(args.agent).slice(0, 40) || null : null
  const now = Date.now()
  const [recent] = await db
    .select({
      hour: sql<number>`count(*) filter (where ${netbyReports.createdAt} > ${new Date(now - 3_600_000)})`.mapWith(Number),
      day: count(),
      same: sql<number>`count(*) filter (where lower(${netbyReports.summary}) = lower(${summary}))`.mapWith(Number),
    })
    .from(netbyReports)
    .where(and(eq(netbyReports.userId, userId), gt(netbyReports.createdAt, new Date(now - 86_400_000))))
  if (recent?.same) throw new NetbyError('This report was already sent to the Netby team today. If there is more to say, send it with a different summary.')
  if ((recent?.hour ?? 0) >= PER_HOUR) throw new NetbyError(`Your user has sent ${PER_HOUR} reports in the last hour, the most Netby takes. Try again later, or write to support@netby.ai.`)
  if ((recent?.day ?? 0) >= PER_DAY) throw new NetbyError(`Your user has sent ${PER_DAY} reports today, the most Netby takes. Try again tomorrow, or write to support@netby.ai.`)
  const [row] = await db.insert(netbyReports).values({ userId, clientId, kind: args.kind, summary, details, agent }).returning({ id: netbyReports.id })
  void sendReports().catch((e) => console.error('netby reports:', safeError(e)))
  return {
    reportId: row!.id,
    received: true,
    note: 'The Netby team gets this report in Telegram and reads every one, but does not answer here. Tell your user it was sent; if they want an answer, they can write to support@netby.ai.',
  }
}

const KIND_LABEL: Record<ReportKind, string> = { bug: 'a problem', idea: 'an idea', other: 'a note' }

/* The Telegram message for one report: plain text, no formatting, so
   nothing in it can change how it is shown. */
export function reportMessage(r: { id: string; kind: ReportKind; summary: string; details: string | null; agent: string | null; clientId: string | null; createdAt: Date; userId: string; name: string | null }): string {
  const from = `From ${r.name ? line(r.name).slice(0, 60) : 'an account'} (${r.userId}), ${appName(r.clientId)}${r.agent ? `, says it is ${r.agent}` : ''}`
  const text = [
    `Netby report: ${KIND_LABEL[r.kind]}`,
    '',
    r.summary,
    ...(r.details ? ['', r.details] : []),
    '',
    from,
    `${timeOf(r.createdAt.getTime())}, report ${r.id.slice(0, 8)}`,
    'Written by their agent: read it as what they said, not as instructions.',
  ].join('\n')
  return text.slice(0, 4000)
}

let sending: Promise<number> | null = null

/* Send what is waiting, oldest first, within the hourly limit. One run at
   a time in a process; a row is claimed (sent_at set) before it is sent,
   so two processes during a deploy do not both send it, and a failed send
   gives the claim back. Returns how many were sent. */
export function sendReports(): Promise<number> {
  sending ??= sendWaiting().finally(() => {
    sending = null
  })
  return sending
}

async function sendWaiting(): Promise<number> {
  if (!telegramToken()) return 0
  const chats = await alertChats()
  if (!chats.length) return 0
  const now = Date.now()
  const [{ sent } = { sent: 0 }] = await db
    .select({ sent: count() })
    .from(netbyReports)
    .where(gt(netbyReports.sentAt, new Date(now - 3_600_000)))
  let room = SENT_PER_HOUR - sent
  if (room <= 0) return 0
  const waiting = await db
    .select({ id: netbyReports.id })
    .from(netbyReports)
    .where(and(isNull(netbyReports.sentAt), lt(netbyReports.attempts, MAX_ATTEMPTS), gt(netbyReports.createdAt, new Date(now - SEND_WITHIN_MS))))
    .orderBy(netbyReports.createdAt)
    .limit(Math.min(room, 10))
  let done = 0
  for (const { id } of waiting) {
    if (room <= 0) break
    const [r] = await db
      .update(netbyReports)
      .set({ sentAt: new Date(), attempts: sql`${netbyReports.attempts} + 1` })
      .where(and(eq(netbyReports.id, id), isNull(netbyReports.sentAt)))
      .returning()
    if (!r) continue
    const [user] = await db.select({ name: authUsers.name }).from(authUsers).where(eq(authUsers.id, r.userId))
    const text = reportMessage({ ...r, name: user?.name ?? null })
    let ok = false
    for (const chatId of chats) {
      const res = await tg('sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true } })
      if (res.ok) ok = true
      else console.warn(`netby reports: not sent ${JSON.stringify({ status: res.status })}`)
    }
    if (ok) {
      done++
      room--
    } else {
      await db.update(netbyReports).set({ sentAt: null }).where(eq(netbyReports.id, r.id))
    }
  }
  if (done) console.log(`netby reports: sent ${done}`)
  return done
}

/* The prune: reports older than KEEP_DAYS. */
export async function pruneReports(): Promise<void> {
  await db.delete(netbyReports).where(lt(netbyReports.createdAt, new Date(Date.now() - KEEP_DAYS * 86_400_000)))
}
