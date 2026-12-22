import { createFileRoute } from '@tanstack/react-router'
import { serveTelegram } from '#/lib/netby/telegram/bot'

/* Telegram's bot sends its updates here (src/lib/netby/telegram/,
   docs/netby.md «Telegram»). 404 when the bot is not configured. */
export const Route = createFileRoute('/telegram/webhook')({
  server: {
    handlers: {
      POST: ({ request }) => serveTelegram(request),
    },
  },
})
