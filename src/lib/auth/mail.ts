import { USER_AGENT } from '#/lib/http/user-agent'
import { SITE } from '#/lib/site'

/* Server only: the email with a sign-in code, sent through Resend's API
   (https://resend.com/docs/api-reference/emails/send-email). RESEND_API_KEY
   and MAIL_FROM come from the environment; without them the email way of
   signing in is off (signInMethods) and nothing is sent. The code itself
   is never logged. */

export const emailCodesEnabled = () => !!process.env.RESEND_API_KEY && !!process.env.MAIL_FROM

export async function sendSignInCode(email: string, code: string): Promise<void> {
  if (!emailCodesEnabled()) {
    console.warn('netby auth: a sign-in code was asked for, but email is not set up')
    return
  }
  const text = [
    `Your code to sign in to ${SITE.name}: ${code}`,
    '',
    'It works for 10 minutes. If you did not ask for it, you can ignore this email.',
    '',
    `${SITE.name} · ${SITE.url}`,
  ].join('\n')
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'content-type': 'application/json',
        'user-agent': USER_AGENT,
      },
      body: JSON.stringify({
        from: process.env.MAIL_FROM,
        to: [email],
        subject: `${code} is your ${SITE.name} code`,
        text,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) console.error('netby auth: the sign-in email was refused', JSON.stringify({ status: res.status }))
  } catch (e) {
    console.error('netby auth: the sign-in email failed', (e as Error).name)
  }
}
