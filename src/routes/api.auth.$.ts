import { createFileRoute } from '@tanstack/react-router'
import { codeMail } from '#/lib/auth/mail'
import { auth } from '#/lib/auth/server'

/* Better Auth's own endpoints: signing in on the site (Google, a code by
   email, a password), sessions, and the OAuth provider's endpoints under
   /api/auth/oauth2/. docs/netby.md, «Sign-in».
   A sign-in code whose email did not go is answered as an error, not as
   Better Auth's «sent» (codeMail, mail.ts). */
const handle = ({ request }: { request: Request }) =>
  codeMail.run({ failed: false }, async () => {
    const res = await auth().handler(request)
    if (res.ok && codeMail.getStore()?.failed && new URL(request.url).pathname.endsWith('/email-otp/send-verification-otp'))
      return Response.json({ code: 'EMAIL_NOT_SENT', message: 'The sign-in email could not be sent.' }, { status: 502 })
    return res
  })

export const Route = createFileRoute('/api/auth/$')({
  server: { handlers: { GET: handle, POST: handle } },
})
