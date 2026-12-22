import { createFileRoute } from '@tanstack/react-router'
import { ensureDeliveryLoop } from '#/lib/netby/delivery'

/* Render's health check (healthCheckPath in render.yaml). Free of the
   database, so a busy database does not take the site down. It also
   starts the webhook retry loop in a freshly booted process
   (ensureDeliveryLoop): Render asks here every few seconds. */
export const Route = createFileRoute('/api/health')({
  server: {
    handlers: {
      GET: () => {
        ensureDeliveryLoop()
        return new Response('ok', { headers: { 'cache-control': 'no-store' } })
      },
    },
  },
})
