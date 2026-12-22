import { auth } from '@clerk/tanstack-react-start/server'
import { createFileRoute } from '@tanstack/react-router'
import { userNames } from '#/lib/auth/user-names'
import { netbyResourceUrl } from '#/lib/netby/config'
import { askToConfirmLink } from '#/lib/netby/telegram/bot'
import { serveTelegramLink } from '#/lib/netby/telegram/link-page'

function linkRequest(request: Request) {
  return serveTelegramLink(request, {
    origin: netbyResourceUrl().origin,
    browserUser: async () => {
      const { isAuthenticated, userId } = await auth()
      return isAuthenticated ? userId : null
    },
    label: async (userId) => (await userNames([userId])).get(userId) ?? 'your Netby account',
    ask: askToConfirmLink,
  })
}

export const Route = createFileRoute('/telegram/link')({
  server: {
    handlers: {
      GET: ({ request }) => linkRequest(request),
      POST: ({ request }) => linkRequest(request),
    },
  },
})
