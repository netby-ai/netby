import { createServerFn } from '@tanstack/react-start'
import { emailCodesEnabled } from './mail'
import { googleClient } from './server'

/* Which ways of signing in this deploy offers: Google when its client is
   set, a code by email when email is set up (mail.ts), a password always
   (for the accounts that have one). For the sign-in page. */
export const signInMethods = createServerFn().handler(async () => ({
  google: !!googleClient().clientId && !!googleClient().clientSecret,
  emailCode: emailCodesEnabled(),
}))
