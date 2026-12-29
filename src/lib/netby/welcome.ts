import { eq, sql } from 'drizzle-orm'
import { db } from '#/db'
import { authUsers } from '#/db/schema'
import { sendMail } from '#/lib/auth/mail'
import { SITE } from '#/lib/site'
import { escapeHtml } from './file-confirmation'
import { inviteOrigin } from './invite'
import { safeError } from './log'
import { stopToken } from './missed'

/* The one email to someone who made an account and is in no group with
   anyone else yet (docs/netby.md, «The first group»). Netby is useful only
   once someone else is in a group with you; people who sign up from a
   directory or the front page arrive alone, and two who did in December
   never came back. So, 30 minutes to two days after the account was made,
   if the person is still in no group with another member, they get one
   email: what to ask their agent, and a button to start a group on
   netby.ai. Never again (welcome_notices), not to someone who stopped
   Netby's emails (email_opt_outs), not to a Telegram-only account (no
   address). Someone who joined from an invite is in a group already and
   gets nothing. Runs every minute in the delivery loop; logs counts only. */

export const WELCOME_AFTER_MINUTES = 30
/* Older accounts are not looked at: the email is for the first days, and
   a deploy does not email everyone who signed up before it. */
const LOOK_BACK_HOURS = 48

async function due(limit: number): Promise<Array<{ id: string; email: string }>> {
  const r = await db.execute(sql`
    select u.id, u.email from auth_users u
    where u.created_at < now() - ${`${WELCOME_AFTER_MINUTES} minutes`}::interval
      and u.created_at > now() - ${`${LOOK_BACK_HOURS} hours`}::interval
      and u.email is not null and u.email <> ''
      and not exists (
        select 1 from members m join groups g on g.id = m.group_id and g.personal_of is null
        where m.user_id = u.id)
      and not exists (select 1 from welcome_notices w where w.user_id = u.id)
      and not exists (select 1 from email_opt_outs o where o.user_id = u.id)
    order by u.created_at
    limit ${limit}`)
  return r.rows as Array<{ id: string; email: string }>
}

/* Runs every minute in the delivery loop (delivery.ts). Returns how many
   emails went. */
export async function noticeWelcome(limit = 20): Promise<number> {
  let sent = 0
  for (const u of await due(limit)) {
    try {
      /* Claimed first, so two processes never send it twice, and a send
         that fails is not tried again. */
      const claimed = await db.execute(sql`insert into welcome_notices (user_id, sent_at) values (${u.id}, now()) on conflict do nothing returning user_id`)
      if (!claimed.rows.length) continue
      const [row] = await db.select({ email: authUsers.email }).from(authUsers).where(eq(authUsers.id, u.id))
      if (!row?.email) continue
      const origin = inviteOrigin()
      const mail = welcomeEmail({ link: `${origin}/groups`, stopLink: `${origin}/unsubscribe?t=${encodeURIComponent(stopToken(u.id))}` })
      const ok = await sendMail(row.email, mail.subject, mail.text, 'the first-group email', {
        html: mail.html,
        headers: { 'List-Unsubscribe': `<${mail.stopLink}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      })
      if (ok) sent++
    } catch (e) {
      console.error('netby welcome notice:', safeError(e))
    }
  }
  if (sent) console.log(`netby welcome notice: sent ${sent}`)
  return sent
}

export const FIRST_GROUP_PROMPT = 'Create a Netby group for planning the Thursday release and give me the invite link.'

export function welcomeEmail(m: { link: string; stopLink: string }): { subject: string; text: string; html: string; stopLink: string } {
  const subject = `Start your first ${SITE.name} group`
  const lede = `${SITE.name} works once someone else is in a group with you. You are in none yet.`
  const how = 'Ask your agent to start one for something you are arranging with other people, for example:'
  const send = 'Send the invite link it gives you to the people you want in the group. They can join in Telegram, in the browser, or with their own agent, without setting anything up.'
  const site = `Or start a group on ${SITE.name} yourself and copy its link from there.`
  const once = 'This is the only email like this.'

  const text = [subject, '', lede, '', how, `\u201c${FIRST_GROUP_PROMPT}\u201d`, '', send, '', site, m.link, '', once, `Stop emails from ${SITE.name}: ${m.stopLink}`, '', `${SITE.name} · ${SITE.url}`].join('\n')

  /* The look of the missed-message email (missed.ts): inline styles in
     tables, system fonts behind Instrument Sans. */
  const font = `'Instrument Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`
  const p = (s: string) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.55;color:#4a4f5c">${escapeHtml(s)}</p>`
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f5f6f8;font-family:${font};color:#14161c">
<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(lede)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f5f6f8"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px">
<tr><td style="padding:0 4px 20px"><a href="${escapeHtml(SITE.url)}"><img src="${escapeHtml(SITE.url)}/brand/netby-logo.png" alt="${escapeHtml(SITE.name)}" height="26" style="display:block;height:26px;width:auto;border:0"></a></td></tr>
<tr><td style="background:#ffffff;border-radius:16px;padding:32px 28px;box-shadow:0 1px 2px rgba(20,22,28,0.04),0 8px 24px rgba(20,22,28,0.06)">
<h1 style="margin:0 0 8px;font-size:24px;line-height:1.25;font-weight:600;color:#14161c">${escapeHtml(subject)}</h1>
${p(lede)}
${p(how)}
<p style="margin:0 0 16px;padding:10px 14px;background:#eef2ff;border-radius:10px;font-size:16px;line-height:1.45;font-weight:600;color:#14161c">${escapeHtml(FIRST_GROUP_PROMPT)}</p>
${p(send)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px"><tr><td align="center" style="background:#14161c;border-radius:10px"><a href="${escapeHtml(m.link)}" style="display:block;padding:14px 20px;font-size:16px;font-weight:600;line-height:20px;color:#ffffff;text-decoration:none">Start a group on ${escapeHtml(SITE.name)}</a></td></tr></table>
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
