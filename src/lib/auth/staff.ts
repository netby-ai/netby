import { auth, clerkClient } from '@clerk/tanstack-react-start/server'
import { redirect } from '@tanstack/react-router'

/* /admin shows every group's members, subscriptions and deliveries (never
   what anyone wrote; docs/netby.md, «The admin page»), so it is staff only.

   Staff is granted per user in Clerk: set `{ "staff": true }` on the
   user's *private* metadata (Clerk dashboard → Users → Metadata →
   Private). Private metadata never leaves the backend. Deny is the
   default: anything other than an explicit `true` is refused. */
export async function requireStaff(): Promise<{ userId: string }> {
  const { isAuthenticated, userId } = await auth()

  if (!isAuthenticated || !userId) {
    throw redirect({ to: '/sign-in/$', params: { _splat: '' } })
  }

  const client = await clerkClient()
  const user = await client.users.getUser(userId)

  if (user.privateMetadata?.staff !== true) {
    /* The same destination as for anyone else, so the page's existence is
       not confirmed. */
    throw redirect({ to: '/' })
  }

  return { userId }
}
