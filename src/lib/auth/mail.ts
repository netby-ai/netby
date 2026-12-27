import { AsyncLocalStorage } from 'node:async_hooks'
import { USER_AGENT } from '#/lib/http/user-agent'
import { SITE } from '#/lib/site'
import { alert } from '#/lib/netby/alerts'

/* Server only: the email with a sign-in code, sent through Resend's API
   (https://resend.com/docs/api-reference/emails/send-email). RESEND_API_KEY
   comes from the environment; without it the email way of signing in is
   off (signInMethods) and nothing is sent. The code itself
   is never logged. MAIL_FROM defaults to signin@netby.ai, which Resend
   sends only once netby.ai is a verified domain there. */

export const emailCodesEnabled = () => !!process.env.RESEND_API_KEY
const mailFrom = () => process.env.MAIL_FROM ?? `${SITE.name} <signin@netby.ai>`

/* Whether the sign-in code went out, for the one request that asked for
   it. Better Auth swallows what sendVerificationOTP throws and answers
   «sent» regardless, so server.ts marks a failed send here and
   src/routes/api.auth.$.ts turns that answer into an error, and the page
   says the code was not sent instead of «We sent a code». */
export const codeMail = new AsyncLocalStorage<{ failed: boolean }>()

/* True once Resend has taken the email. */
export async function sendSignInCode(email: string, code: string): Promise<boolean> {
  if (!emailCodesEnabled()) {
    console.warn('netby auth: a sign-in code was asked for, but email is not set up')
    return false
  }
  const text = [
    `Your code to sign in to ${SITE.name}: ${code}`,
    '',
    'It works for 10 minutes. If you did not ask for it, you can ignore this email.',
    '',
    `${SITE.name} · ${SITE.url}`,
  ].join('\n')
  return sendMail(email, `${code} is your ${SITE.name} code`, text, 'the sign-in email')
}

/* One email through Resend: plain text, and an HTML version when given.
   Also the note to someone who uses Netby only in the browser that a
   group has a new message (src/lib/netby/browser.ts) and the note that a
   message reached none of someone's apps (src/lib/netby/missed.ts).
   Neither the address nor the text is logged. True once Resend has taken
   it. */
export type MailExtras = { html?: string; headers?: Record<string, string> }

export async function sendMail(to: string, subject: string, text: string, what = 'an email', extras: MailExtras = {}): Promise<boolean> {
  if (!emailCodesEnabled()) return false
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'content-type': 'application/json',
        'user-agent': USER_AGENT,
      },
      body: JSON.stringify({ from: mailFrom(), to: [to], subject, text, ...(extras.html ? { html: extras.html } : {}), ...(extras.headers ? { headers: extras.headers } : {}) }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      console.error(`netby mail: ${what} was refused`, JSON.stringify({ status: res.status }))
      alert('email refused', { what, status: res.status })
    }
    return res.ok
  } catch (e) {
    console.error(`netby mail: ${what} failed`, (e as Error).name)
    alert('email failed', { what, error: (e as Error).name })
    return false
  }
}
