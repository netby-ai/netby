import { createFileRoute } from '@tanstack/react-router'
import { netbyResourceUrl } from '#/lib/netby/config'
import { resumeMissedEmails, stopMissedEmails, stopTokenUser } from '#/lib/netby/missed'
import { serveUnsubscribe } from '#/lib/netby/unsubscribe-page'

function unsubscribe(request: Request) {
  return serveUnsubscribe(request, { origin: netbyResourceUrl().origin, userOf: stopTokenUser, stop: stopMissedEmails, resume: resumeMissedEmails })
}

export const Route = createFileRoute('/unsubscribe')({
  server: {
    handlers: {
      GET: ({ request }) => unsubscribe(request),
      POST: ({ request }) => unsubscribe(request),
    },
  },
})
