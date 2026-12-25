import { createFileRoute } from '@tanstack/react-router'
import { forwardToProvider } from '#/lib/auth/issuer'

/* The issuer's revocation address, https://clerk.netby.ai/oauth/token/revoke,
   as Clerk had it (src/lib/auth/issuer.ts). */
export const Route = createFileRoute('/oauth/token_/revoke')({
  server: { handlers: { POST: ({ request }) => forwardToProvider(request, 'revoke') } },
})
