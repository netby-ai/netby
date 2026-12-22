import { createFileRoute } from '@tanstack/react-router'
import { ensureDeliveryLoop } from '#/lib/netby/delivery'
import { ensureTelegramWebhook } from '#/lib/netby/telegram/bot'
import { telegramWebhookUrl } from '#/lib/netby/telegram/config'

/* Render's health check (healthCheckPath in render.yaml). Free of the
   database, so a busy database does not take the site down. It also
   starts the webhook retry loop in a freshly booted process
   (ensureDeliveryLoop): Render asks here every few seconds. When the
   Telegram bot is configured it also sets its webhook once. */
export const Route = createFileRoute('/api/health')({
  server: {
    handlers: {
      GET: () => {
        ensureDeliveryLoop()
        /* And, once per process, points Telegram's bot at this server. */
        ensureTelegramWebhook(telegramWebhookUrl())
        return new Response('ok', { headers: { 'cache-control': 'no-store' } })
      },
    },
  },
})
