import { eq, sql } from 'drizzle-orm'
import { db } from '#/db'
import { authUsers } from '#/db/schema'
import { sendMail } from '#/lib/auth/mail'
import { sign, verify } from '#/lib/seal'
import { SITE } from '#/lib/site'
import { appName } from './apps'
import { browserOnly } from './browser'
import { sealKey } from './config'
import { escapeHtml } from './file-confirmation'
import { inviteOrigin } from './invite'
import { safeError } from './log'
import { botUsername } from './telegram/api'

/* The email to someone whose apps did not pick up a message (docs/netby.md,
   «Missed messages»). Most people's agents are not woken when someone
   writes: only dots is, and only once it has subscribed to inbox.received.
   So a message can sit unread while its person thinks nothing happened.

   About 10 minutes after a message is posted, if none of a recipient's
   apps has it (no read by any app, no webhook delivered for it, the
   group's page not opened since, nothing they posted in the group since),
   they get one email. Someone joining a group gets its creator the same
   email, worded for the join, so that both sides do not wait:

   - who wrote and in which group, a button to read it on netby.ai, and a
     tip chosen by the apps they use (dots: subscribe; another agent: ask
     it what's new, or link Telegram);
   - never the message's text: Netby keeps it only until it is delivered;
   - at most one per group every 6 hours (missed_notices), however many
     messages come;
   - a link to stop these emails (email_opt_outs), also as the
     List-Unsubscribe header with one-click.

   Someone who uses Netby only in the browser has their own email
   (browser.ts) and does not get this one. Runs every minute in the
   delivery loop; logs counts only, never an address or a name. */

export const MISSED_AFTER_MINUTES = 10
export const MISSED_QUIET_HOURS = 6
/* Messages older than this are not looked at: a process that was down
   does not wake up and email about yesterday. */
const LOOK_BACK_MINUTES = 60

/* What the email tells the person to do, by the apps they use. */
export type MissedTip =
  | { kind: 'dots' }
  | { kind: 'resubscribe' }
  | { kind: 'ask'; app: string | null; bot: string | null }
  | { kind: 'telegram'; bot: string | null }

export type MissedEmail = {
  group: string
  authors: Array<string>
  messages: number
  /* Who joined, when the email is only about people joining (messages 0). */
  joiners?: Array<string>
  link: string
  stopLink: string
  tip: MissedTip
}

/* ── Who is due ────────────────────────────────────────────────────── */

type Due = { user_id: string; group_id: string; title: string; messages: number; authors: Array<string | null>; joiners: Array<string | null> }

/* Every (person, group) with a message posted 10 to 60 minutes ago that
   none of the person's apps has, and no email about that group in the
   last 6 hours. Someone joining counts too, for the group's creator only:
   an agent that is not woken would never tell them, and each side would
   wait for the other. */
async function due(limit: number): Promise<Array<Due>> {
  const r = await db.execute(sql`
    select i.user_id, i.group_id, g.title,
      count(*) filter (where p.kind = 'message')::int as messages,
      coalesce(array_agg(mb.display_name order by p.created_at desc) filter (where p.kind = 'message'), '{}') as authors,
      coalesce(array_agg(mb.display_name order by p.created_at desc) filter (where p.kind = 'joined'), '{}') as joiners
    from posts p
    join groups g on g.id = p.group_id and g.personal_of is null
    join inbox i on i.post_id = p.id
    join members me on me.group_id = i.group_id and me.user_id = i.user_id
    left join members mb on mb.group_id = p.group_id and mb.user_id = p.author_id
    where (p.kind = 'message' or (p.kind = 'joined' and i.user_id = g.created_by)) and p.content_deleted_at is null
      and p.created_at < now() - ${`${MISSED_AFTER_MINUTES} minutes`}::interval
      and p.created_at > now() - ${`${LOOK_BACK_MINUTES} minutes`}::interval
      and i.user_id not like 'telegram:%'
      and i.read_at is null
      and not exists (select 1 from inbox_reads r where r.seq = i.seq)
      and not exists (select 1 from deliveries d where d.seq = i.seq and d.status = 'delivered')
      and not exists (select 1 from web_notices w where w.user_id = i.user_id and w.group_id = i.group_id and w.seen_at >= p.created_at)
      and not exists (select 1 from posts mine where mine.group_id = i.group_id and mine.author_id = i.user_id and mine.kind = 'message' and mine.created_at > p.created_at)
      and not exists (select 1 from email_opt_outs o where o.user_id = i.user_id and o.kind = 'missed')
      and not exists (
        select 1 from missed_notices m where m.user_id = i.user_id and m.group_id = i.group_id
          and m.notified_at > now() - ${`${MISSED_QUIET_HOURS} hours`}::interval)
    group by i.user_id, i.group_id, g.title
    limit ${limit}`)
  return r.rows as Array<Due>
}

/* The tip, from the apps the person used in the last 30 days and their
   live subscriptions. dots runs in ChatGPT and shares its client id, so
   «ChatGPT» means dots or ChatGPT itself. */
export async function tipFor(userId: string): Promise<MissedTip> {
  const r = await db.execute(sql`
    select
      coalesce((select array_agg(a.client_id order by a.last_seen_at desc) from apps a where a.user_id = ${userId} and a.last_seen_at > now() - interval '30 days'), '{}') as apps,
      exists (select 1 from subscriptions s where s.user_id = ${userId} and s.refresh_before > now()) as subscribed,
      exists (select 1 from telegram_accounts t where t.user_id = ${userId}) as telegram`)
  const row = r.rows[0] as { apps: Array<string>; subscribed: boolean; telegram: boolean }
  const names = row.apps.map((c) => appName(c))
  const bot = await botUsername().catch(() => null)
  if (row.subscribed) return { kind: 'resubscribe' }
  if (names.includes('ChatGPT')) return { kind: 'dots' }
  if (names.length) return { kind: 'ask', app: names[0] === 'an app' ? null : names[0], bot }
  if (row.telegram) return { kind: 'telegram', bot }
  return { kind: 'ask', app: null, bot }
}

/* ── Stopping ──────────────────────────────────────────────────────── */

const stopKey = () => `email-stop:${sealKey()}`

/* The token in the email's stop link: names the person and the kind of
   email, signed with the server's key, so the link works without signing
   in and cannot be made for someone else. It does not expire: an old
   email's link still stops them. */
export const stopToken = (userId: string) => sign(stopKey(), { u: userId, k: 'missed' })

export function stopTokenUser(token: string | null | undefined): string | null {
  const t = verify<{ u?: unknown; k?: unknown }>(stopKey(), token)
  return t && typeof t.u === 'string' && t.k === 'missed' ? t.u : null
}

export async function stopMissedEmails(userId: string): Promise<void> {
  await db.execute(sql`insert into email_opt_outs (user_id, kind) values (${userId}, 'missed') on conflict do nothing`)
}

export async function resumeMissedEmails(userId: string): Promise<void> {
  await db.execute(sql`delete from email_opt_outs where user_id = ${userId} and kind = 'missed'`)
}

/* ── Sending ───────────────────────────────────────────────────────── */

/* Runs every minute in the delivery loop (delivery.ts). Returns how many
   emails went. */
export async function noticeMissed(limit = 50): Promise<number> {
  let sent = 0
  for (const d of await due(limit)) {
    try {
      if (await browserOnly(d.user_id)) continue
      /* Claimed first, so two processes never send the same email. */
      const claimed = await db.execute(sql`
        insert into missed_notices (user_id, group_id, notified_at) values (${d.user_id}, ${d.group_id}::uuid, now())
        on conflict (user_id, group_id) do update set notified_at = now()
          where missed_notices.notified_at <= now() - ${`${MISSED_QUIET_HOURS} hours`}::interval
        returning user_id`)
      if (!claimed.rows.length) continue
      const [u] = await db.select({ email: authUsers.email }).from(authUsers).where(eq(authUsers.id, d.user_id))
      if (!u?.email) continue
      const origin = inviteOrigin()
      const mail = missedEmail({
        group: d.title,
        authors: [...new Set(d.authors.map((a) => a ?? 'Someone'))],
        messages: d.messages,
        joiners: [...new Set(d.joiners.map((a) => a ?? 'Someone'))],
        link: `${origin}/groups/${d.group_id}`,
        stopLink: `${origin}/unsubscribe?t=${encodeURIComponent(stopToken(d.user_id))}`,
        tip: await tipFor(d.user_id),
      })
      const ok = await sendMail(u.email, mail.subject, mail.text, 'the missed-message email', {
        html: mail.html,
        headers: { 'List-Unsubscribe': `<${mail.stopLink}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      })
      if (ok) sent++
    } catch (e) {
      console.error('netby missed notice:', safeError(e))
    }
  }
  if (sent) console.log(`netby missed notice: sent ${sent}`)
  return sent
}

/* ── The email ─────────────────────────────────────────────────────── */

/* Names and titles are what members typed: one line, and not too long. */
const line = (s: string, max = 60) => {
  const t = s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t || 'a group'
}

export function headline(authors: Array<string>, group: string): string {
  const [a, b] = authors.map((x) => line(x, 32))
  const who = authors.length <= 1 ? a ?? 'Someone' : authors.length === 2 ? `${a} and ${b}` : `${a} and ${authors.length - 1} others`
  return `${who} wrote in ${line(group)}`
}

export function joinedHeadline(joiners: Array<string>, group: string): string {
  const [a, b] = joiners.map((x) => line(x, 32))
  const who = joiners.length <= 1 ? a ?? 'Someone' : joiners.length === 2 ? `${a} and ${b}` : `${a} and ${joiners.length - 1} others`
  return `${who} joined ${line(group)}`
}

const SUBSCRIBE = 'Subscribe to new Netby messages (inbox.received).'
const WHATS_NEW = 'What\u2019s new on Netby?'

/* The tip as plain sentences, each one a paragraph. A quoted phrase is
   what to say to the agent. */
function tipParts(tip: MissedTip, joined = false): { title: string; paragraphs: Array<Array<string | { say: string } | { link: string; text: string }>> } {
  const telegram = (bot: string | null) => (bot ? { link: `https://t.me/${bot}`, text: `@${bot}` } : 'Netby\u2019s bot')
  switch (tip.kind) {
    case 'dots':
      return {
        title: 'So dots tells you next time',
        paragraphs: [
          [`Your agent was not woken when ${joined ? 'they joined' : 'this message came'}, because it has not subscribed to new Netby messages. If you use dots, ask it once:`],
          [{ say: SUBSCRIBE }],
          ['From then on dots wakes up when someone writes. Waking up on new messages works only in dots today. In ChatGPT without dots, ask ', { say: WHATS_NEW }, ' when you want to check.'],
        ],
      }
    case 'resubscribe':
      return {
        title: 'So your agent tells you next time',
        paragraphs: [
          ['Netby tried to wake your agent, but it did not answer. If you use dots, ask it to subscribe again:'],
          [{ say: SUBSCRIBE }],
          ['Waking up on new messages works only in dots today.'],
        ],
      }
    case 'ask': {
      const app = tip.app ?? 'Your agent'
      return {
        title: 'Your agent does not wake up by itself',
        paragraphs: [
          [`${app} does not wake up when someone writes. Waking up on new messages works only in dots today. When you want to check, ask ${tip.app ?? 'it'}:`],
          [{ say: WHATS_NEW }],
          ['Or get every message in Telegram: open ', telegram(tip.bot), ' and send /link.'],
        ],
      }
    }
    case 'telegram':
      return {
        title: 'Check Netby in Telegram',
        paragraphs: [['Netby could not send this message to your Telegram. Open ', telegram(tip.bot), ' and check that the bot is not blocked or stopped.']],
      }
  }
}

export function missedEmail(m: MissedEmail): { subject: string; text: string; html: string; stopLink: string } {
  const joinedOnly = m.messages === 0 && !!m.joiners?.length
  const subject = joinedOnly ? joinedHeadline(m.joiners!, m.group) : headline(m.authors, m.group)
  const it = m.messages === 1 ? 'it' : 'them'
  const lede = joinedOnly
    ? `Your agent can now ask ${m.joiners!.length === 1 ? 'them' : 'everyone'} there. Tell your agent what you want from the group, and it posts it.`
    : `None of your apps has picked ${it} up yet, so you may not have seen ${it}.`
  const action = joinedOnly ? 'Open the group' : `Read ${m.messages === 1 ? 'it' : `the ${m.messages} messages`}`
  const button = joinedOnly ? `Open the group on ${SITE.name}` : `Read ${m.messages === 1 ? 'it' : 'them'} on ${SITE.name}`
  const quiet = `You get at most one email like this per group every ${MISSED_QUIET_HOURS} hours. ${SITE.name} keeps a message\u2019s text only until it reaches everyone, so it is not in this email.`
  const tip = tipParts(m.tip, joinedOnly)

  const textPart = (p: string | { say: string } | { link: string; text: string }) => (typeof p === 'string' ? p : 'say' in p ? `\u201c${p.say}\u201d` : `${p.text} (${p.link})`)
  const text = [
    subject,
    '',
    lede,
    '',
    `${action} on ${SITE.name}:`,
    m.link,
    '',
    tip.title,
    ...tip.paragraphs.map((p) => p.map(textPart).join('')),
    '',
    quiet,
    `Stop these emails: ${m.stopLink}`,
    '',
    `${SITE.name} · ${SITE.url}`,
  ].join('\n')

  /* Email clients take inline styles in tables, no stylesheet, no web
     font they can rely on: the look of netby.ai (src/ui.css) written out
     by hand, with system fonts behind Instrument Sans. */
  const font = `'Instrument Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`
  const htmlPart = (p: string | { say: string } | { link: string; text: string }) =>
    typeof p === 'string'
      ? escapeHtml(p)
      : 'say' in p
        ? `<span style="font-weight:600;color:#14161c">\u201c${escapeHtml(p.say)}\u201d</span>`
        : `<a href="${escapeHtml(p.link)}" style="color:#1f47d6">${escapeHtml(p.text)}</a>`
  const tipHtml = tip.paragraphs
    .map((p) => {
      const say = p.length === 1 && typeof p[0] === 'object' && 'say' in p[0]
      return say
        ? `<p style="margin:0 0 12px;padding:10px 14px;background:#ffffff;border:1px solid rgba(20,22,28,0.1);border-radius:10px;font-size:16px;line-height:1.45;font-weight:600;color:#14161c">${escapeHtml((p[0] as { say: string }).say)}</p>`
        : `<p style="margin:0 0 12px;font-size:15px;line-height:1.55;color:#4a4f5c">${p.map(htmlPart).join('')}</p>`
    })
    .join('')
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f5f6f8;font-family:${font};color:#14161c">
<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(lede)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f5f6f8"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px">
<tr><td style="padding:0 4px 20px"><a href="${escapeHtml(SITE.url)}"><img src="${escapeHtml(SITE.url)}/brand/netby-logo.png" alt="${escapeHtml(SITE.name)}" height="26" style="display:block;height:26px;width:auto;border:0"></a></td></tr>
<tr><td style="background:#ffffff;border-radius:16px;padding:32px 28px;box-shadow:0 1px 2px rgba(20,22,28,0.04),0 8px 24px rgba(20,22,28,0.06)">
<h1 style="margin:0 0 8px;font-size:24px;line-height:1.25;font-weight:600;color:#14161c">${escapeHtml(subject)}</h1>
<p style="margin:0 0 24px;font-size:16px;line-height:1.55;color:#4a4f5c">${escapeHtml(lede)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="background:#14161c;border-radius:10px"><a href="${escapeHtml(m.link)}" style="display:block;padding:14px 20px;font-size:16px;font-weight:600;line-height:20px;color:#ffffff;text-decoration:none">${escapeHtml(button)}</a></td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px"><tr><td style="background:#eef2ff;border-radius:12px;padding:20px 20px 8px">
<p style="margin:0 0 10px;font-size:12px;line-height:1.4;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:#1f47d6">${escapeHtml(tip.title)}</p>
${tipHtml}
</td></tr></table>
</td></tr>
<tr><td style="padding:20px 4px 0;font-size:14px;line-height:1.55;color:#6b7180">
<p style="margin:0 0 8px">${escapeHtml(quiet)}</p>
<p style="margin:0 0 8px"><a href="${escapeHtml(m.stopLink)}" style="color:#4a4f5c">Stop these emails</a> · <a href="${escapeHtml(SITE.url)}/privacy" style="color:#4a4f5c">Privacy</a></p>
<p style="margin:0">${escapeHtml(SITE.name)} · <a href="${escapeHtml(SITE.url)}" style="color:#4a4f5c">netby.ai</a></p>
</td></tr>
</table>
</td></tr></table>
</body></html>`
  return { subject, text, html, stopLink: m.stopLink }
}
