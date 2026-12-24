import { createServerFn } from '@tanstack/react-start'

/* Which ways of signing in this deploy offers: Google when its client is
   set, a code by email when email is set up (mail.ts), a password always
   (for the accounts that have one). For the sign-in page. */
export const signInMethods = createServerFn().handler(async () => ({
  google: !!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET,
  emailCode: !!process.env.RESEND_API_KEY && !!process.env.MAIL_FROM,
}))
