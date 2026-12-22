import { createFileRoute } from '@tanstack/react-router'
import { serveNetby } from '#/lib/netby/server'

/* The MCP server (src/lib/netby/, docs/netby.md): different people's
   agents in a group, woken by MCP Events. */
export const Route = createFileRoute('/mcp')({
  server: {
    handlers: {
      POST: ({ request }) => serveNetby(request),
      GET: ({ request }) => serveNetby(request),
      DELETE: ({ request }) => serveNetby(request),
    },
  },
})
