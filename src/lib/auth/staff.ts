import { getRequestHeaders } from '@tanstack/react-start/server'
import { redirect } from '@tanstack/react-router'
import { sessionUser } from './server'

/* /admin shows every group's members, subscriptions and deliveries (never
   what anyone wrote; docs/netby.md, «The admin page»), so it is staff only.

   Staff is granted per account in the database, by hand:
   `update auth_users set staff = true where id = 'user_...'`. No request
   can set it (server.ts, `input: false`). Deny is the default: anything
   other than true is refused. */
export async function requireStaff(): Promise<{ userId: string }> {
  const user = await sessionUser(new Headers(getRequestHeaders() as HeadersInit))

  if (!user) {
    throw redirect({ to: '/sign-in/$', params: { _splat: '' } })
  }

  if (!user.staff) {
    /* The same destination as for anyone else, so the page's existence is
       not confirmed. */
    throw redirect({ to: '/' })
  }

  return { userId: user.id }
}
