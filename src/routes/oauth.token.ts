import { createFileRoute } from '@tanstack/react-router'
import { forwardToProvider } from '#/lib/auth/issuer'

/* The issuer's token address, https://clerk.netby.ai/oauth/token, as Clerk
   had it (src/lib/auth/issuer.ts). */
export const Route = createFileRoute('/oauth/token')({
  server: { handlers: { POST: ({ request }) => forwardToProvider(request, 'token') } },
})
