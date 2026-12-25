import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { alert, installCrashAlerts, routeOf } from '#/lib/netby/alerts'

/* The server's entry: TanStack Start's own handler, with one addition:
   an answer of 500 or more, or a request that throws, is an alert
   (src/lib/netby/alerts.ts). The address is reported without ids or
   tokens (routeOf). */
installCrashAlerts()

export default createServerEntry({
  async fetch(request, opts) {
    const route = () => {
      try {
        return routeOf(new URL(request.url).pathname)
      } catch {
        return '/…'
      }
    }
    let res: Response
    try {
      res = await handler.fetch(request, opts)
    } catch (e) {
      alert('server error', { method: request.method, path: route(), error: (e as Error)?.name ?? 'unknown' })
      throw e
    }
    if (res.status >= 500) alert('server error', { method: request.method, path: route(), status: res.status })
    return res
  },
})
