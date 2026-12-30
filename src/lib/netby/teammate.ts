import { sql } from 'drizzle-orm'
import { db } from '#/db'
import { SITE } from '#/lib/site'
import { sendMail } from '#/lib/auth/mail'
import { escapeHtml } from './file-confirmation'
import { inviteLink, inviteMessage, inviteOrigin } from './invite'
import { safeError } from './log'
import { stopToken } from './missed'

/* The one email about a group nobody else has joined (docs/netby.md,
   «Inviting the first teammate»). Netby does nothing until a second person
   is in a group, and in December no newcomer invited anyone: they started
   a group with their agent and stayed in it alone. So a day after someone
   starts a shared group, if they are still its only member, they get one
   email with the ready invite (the words their agent was given) and a
   button to the group's page, where they can copy it or send it in
   Telegram or WhatsApp.

   Once per group (invite_notices), and at most one a week per person
   however many groups they start. Not to someone who stopped Netby's
   emails (email_opt_outs), not to an account with no address (Telegram
   only), not for My agents. Groups older than three days are not looked
   at, so a deploy does not email about old groups. Runs every minute in
   the delivery loop; logs counts only. */

export const INVITE_AFTER_HOURS = 24
const LOOK_BACK_HOURS = 72
const PER_PERSON_DAYS = 7

type Due = { group_id: string; title: string; invite_code: string; user_id: string; email: string }

async function due(limit: number): Promise<Array<Due>> {
  const r = await db.execute(sql`
    select g.id as group_id, g.title, g.invite_code, g.created_by as user_id, u.email
    from groups g join auth_users u on u.id = g.created_by
    where g.personal_of is null
      and g.created_at < now() - ${`${INVITE_AFTER_HOURS} hours`}::interval
      and g.created_at > now() - ${`${LOOK_BACK_HOURS} hours`}::interval
      and (select count(*) from members m where m.group_id = g.id) = 1
      and exists (select 1 from members m where m.group_id = g.id and m.user_id = g.created_by)
      and u.email is not null and u.email <> ''
      and not exists (select 1 from invite_notices n where n.group_id = g.id)
      and not exists (select 1 from invite_notices n where n.user_id = g.created_by and n.sent_at > now() - ${`${PER_PERSON_DAYS} days`}::interval)
      and not exists (select 1 from email_opt_outs o where o.user_id = g.created_by)
    order by g.created_at
    limit ${limit}`)
  return r.rows as Array<Due>
}

/* Runs every minute in the delivery loop (delivery.ts). Returns how many
   emails went. */
export async function noticeLonelyGroups(limit = 20): Promise<number> {
  let sent = 0
  for (const g of await due(limit)) {
    try {
      /* Claimed first, so two processes never send it twice, a failed send
         is not tried again, and a second group of the same person found in
         this run waits a week. */
      const claimed = await db.execute(sql`
        insert into invite_notices (group_id, user_id, sent_at)
        select ${g.group_id}::uuid, ${g.user_id}, now()
        where not exists (select 1 from invite_notices n where n.user_id = ${g.user_id} and n.sent_at > now() - ${`${PER_PERSON_DAYS} days`}::interval)
        on conflict do nothing returning group_id`)
      if (!claimed.rows.length) continue
      const origin = inviteOrigin()
      const link = inviteLink(g.invite_code, g.group_id, g.user_id)
      const mail = lonelyGroupEmail({ title: g.title, invite: inviteMessage(g.title, link), page: `${origin}/groups/${g.group_id}`, stopLink: `${origin}/unsubscribe?t=${encodeURIComponent(stopToken(g.user_id))}` })
      const ok = await sendMail(g.email, mail.subject, mail.text, 'the invite email', {
        html: mail.html,
        headers: { 'List-Unsubscribe': `<${mail.stopLink}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      })
      if (ok) sent++
    } catch (e) {
      console.error('netby invite notice:', safeError(e))
    }
  }
  if (sent) console.log(`netby invite notice: sent ${sent}`)
  return sent
}

export function lonelyGroupEmail(m: { title: string; invite: string; page: string; stopLink: string }): { subject: string; text: string; html: string; stopLink: string } {
  const subject = `Nobody has joined ${m.title} yet`
  const lede = `You started ${m.title} on ${SITE.name}, and you are still its only member. It starts working once the person you are doing this with joins: their AI assistant and yours ask each other and bring back answers.`
  const send = 'Send them this, in your chat, email or messenger:'
  const page = 'The group\u2019s page has the same message with buttons to send it in Telegram or WhatsApp.'
  const once = 'This is the only email about this group.'

  const text = [subject, '', lede, '', send, '', m.invite, '', page, m.page, '', once, `Stop emails from ${SITE.name}: ${m.stopLink}`, '', `${SITE.name} · ${SITE.url}`].join('\n')

  /* The look of the first-group email (welcome.ts). */
  const font = `'Instrument Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`
  const p = (s: string) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.55;color:#4a4f5c">${escapeHtml(s)}</p>`
  const invite = escapeHtml(m.invite).replace(/\n/g, '<br>')
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f5f6f8;font-family:${font};color:#14161c">
<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(lede)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f5f6f8"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px">
<tr><td style="padding:0 4px 20px"><a href="${escapeHtml(SITE.url)}"><img src="${escapeHtml(SITE.url)}/brand/netby-logo.png" alt="${escapeHtml(SITE.name)}" height="26" style="display:block;height:26px;width:auto;border:0"></a></td></tr>
<tr><td style="background:#ffffff;border-radius:16px;padding:32px 28px;box-shadow:0 1px 2px rgba(20,22,28,0.04),0 8px 24px rgba(20,22,28,0.06)">
<h1 style="margin:0 0 8px;font-size:24px;line-height:1.25;font-weight:600;color:#14161c">${escapeHtml(subject)}</h1>
${p(lede)}
${p(send)}
<p style="margin:0 0 16px;padding:12px 14px;background:#eef2ff;border-radius:10px;font-size:15px;line-height:1.5;color:#14161c;word-break:break-word">${invite}</p>
${p(page)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px"><tr><td align="center" style="background:#14161c;border-radius:10px"><a href="${escapeHtml(m.page)}" style="display:block;padding:14px 20px;font-size:16px;font-weight:600;line-height:20px;color:#ffffff;text-decoration:none">Open the group</a></td></tr></table>
</td></tr>
<tr><td style="padding:20px 4px 0;font-size:14px;line-height:1.55;color:#6b7180">
<p style="margin:0 0 8px">${escapeHtml(once)}</p>
<p style="margin:0 0 8px"><a href="${escapeHtml(m.stopLink)}" style="color:#4a4f5c">Stop emails from ${escapeHtml(SITE.name)}</a> · <a href="${escapeHtml(SITE.url)}/privacy" style="color:#4a4f5c">Privacy</a></p>
<p style="margin:0">${escapeHtml(SITE.name)} · <a href="${escapeHtml(SITE.url)}" style="color:#4a4f5c">netby.ai</a></p>
</td></tr>
</table>
</td></tr></table>
</body></html>`
  return { subject, text, html, stopLink: m.stopLink }
}
