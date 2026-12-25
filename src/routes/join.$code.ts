import { createFileRoute } from '@tanstack/react-router'
import { sessionUser } from '#/lib/auth/server'
import { netbyResourceUrl } from '#/lib/netby/config'
import { serveInvite } from '#/lib/netby/invite-page'
import { botUsername } from '#/lib/netby/telegram/api'
import { telegramEnabled } from '#/lib/netby/telegram/config'

/* An invite link, https://netby.ai/join/<code>?by=<ref> (invite-page.ts). */
function invite(request: Request, code: string) {
  return serveInvite(request, code, {
    origin: netbyResourceUrl().origin,
    browserUser: async () => (await sessionUser(request.headers))?.id ?? null,
    bot: async () => (telegramEnabled() ? botUsername().catch(() => null) : null),
  })
}

export const Route = createFileRoute('/join/$code')({
  server: {
    handlers: {
      GET: ({ request, params }) => invite(request, params.code),
      POST: ({ request, params }) => invite(request, params.code),
    },
  },
})
