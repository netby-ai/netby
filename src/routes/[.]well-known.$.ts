import { createFileRoute } from '@tanstack/react-router'
import { forwardToProvider, issuerMetadataResponse } from '#/lib/auth/issuer'
import { netbyResourceMetadata } from '#/lib/netby/server'

/* OAuth discovery for /mcp: /.well-known/oauth-protected-resource/mcp is
   where a client starts, the root form is for clients that probe it. It
   names the issuer, https://clerk.netby.ai, which is this app too: its
   metadata and keys are the next three (src/lib/auth/issuer.ts).
   openai-apps-challenge is the token OpenAI's platform gives to prove the
   domain when the plugin is submitted (docs/submission.md), set in
   OPENAI_APPS_CHALLENGE. Anything else under /.well-known is not ours to
   answer. */
export const Route = createFileRoute('/.well-known/$')({
  server: {
    handlers: {
      GET: ({ params, request }) => {
        switch (params._splat) {
          case 'oauth-protected-resource/mcp':
          case 'oauth-protected-resource':
            return netbyResourceMetadata()
          case 'oauth-authorization-server':
          case 'openid-configuration':
            return issuerMetadataResponse()
          case 'jwks.json':
            return forwardToProvider(request, 'jwks')
          case 'openai-apps-challenge': {
            const token = process.env.OPENAI_APPS_CHALLENGE?.trim()
            if (token) return new Response(token, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
            return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })
          }
          default:
            return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })
        }
      },
    },
  },
})
