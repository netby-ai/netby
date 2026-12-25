import { createFileRoute } from '@tanstack/react-router'
import { forwardToProvider } from '#/lib/auth/issuer'

/* The issuer's authorize address, https://clerk.netby.ai/oauth/authorize,
   as Clerk had it (src/lib/auth/issuer.ts). */
export const Route = createFileRoute('/oauth/authorize')({
  server: {
    handlers: {
      GET: ({ request }) => forwardToProvider(request, 'authorize'),
      POST: ({ request }) => forwardToProvider(request, 'authorize'),
    },
  },
})
