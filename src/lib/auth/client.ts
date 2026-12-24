import { createAuthClient } from 'better-auth/react'
import { emailOTPClient } from 'better-auth/client/plugins'
import { oauthProviderClient } from '@better-auth/oauth-provider/client'

/* The browser's side of signing in (src/routes/sign-in.$.tsx,
   src/components/Site.tsx). oauthProviderClient adds the signed OAuth
   request in the page's address to every sign-in call, so signing in in
   the middle of an agent's connection carries on to the agent. */
export const authClient = createAuthClient({
  basePath: '/api/auth',
  plugins: [emailOTPClient(), oauthProviderClient()],
})
