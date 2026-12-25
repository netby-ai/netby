import { createFileRoute } from '@tanstack/react-router'

/* The first form of an invite link, /j/<code>: sent to /join/<code> with
   its query (who sent it), so a link already shared keeps working. 308
   keeps a POST a POST. */
function moved(request: Request, code: string) {
  const url = new URL(request.url)
  return new Response(null, { status: 308, headers: { location: `/join/${encodeURIComponent(code)}${url.search}`, 'cache-control': 'no-store' } })
}

export const Route = createFileRoute('/j/$code')({
  server: {
    handlers: {
      GET: ({ request, params }) => moved(request, params.code),
      POST: ({ request, params }) => moved(request, params.code),
    },
  },
})
