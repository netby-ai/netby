import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { alert, installCrashAlerts, routeOf } from '#/lib/netby/alerts'
import { authBaseUrl, cookieDomain } from '#/lib/auth/config'
import { countVisit, markToSet, sourceCookie } from '#/lib/netby/sources'
import { handleSearchGateway } from '#/lib/netby/search-gateway'

/* The server's entry: TanStack Start's own handler, with one addition:
   an answer of 500 or more, or a request that throws, is an alert
   (src/lib/netby/alerts.ts). The address is reported without ids or
   tokens (routeOf). And a page opened from a marked link
   (netby.ai/?from=instagram) sets the mark's cookie and is counted
   (src/lib/netby/sources.ts). */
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
      const publicSearch = await handleSearchGateway(request)
      if (publicSearch) return publicSearch
      res = await handler.fetch(request, opts)
    } catch (e) {
      alert('server error', { method: request.method, path: route(), error: (e as Error)?.name ?? 'unknown' })
      throw e
    }
    if (res.status >= 500) alert('server error', { method: request.method, path: route(), status: res.status })
    const mark = res.status < 400 ? markToSet(request, res.status) : null
    if (!mark) return res
    void countVisit(mark)
    const marked = new Response(res.body, res)
    marked.headers.append('set-cookie', sourceCookie(mark, { secure: authBaseUrl().startsWith('https://'), domain: cookieDomain() }))
    return marked
  },
})
