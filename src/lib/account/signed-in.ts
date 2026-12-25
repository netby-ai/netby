import { getRequestHeaders } from '@tanstack/react-start/server'
import { redirect } from '@tanstack/react-router'
import { sessionUser } from '#/lib/auth/server'

/* Server only: the signed-in person's id, or a redirect to the sign-in
   page that comes back to `back` afterwards. Called from server function
   handlers (src/lib/account/groups.ts), never from a file a component
   imports. */
export async function requireUser(back: string): Promise<string> {
  const user = await sessionUser(new Headers(getRequestHeaders() as HeadersInit))
  if (!user) throw redirect({ href: `/sign-in?redirect_url=${encodeURIComponent(back)}` })
  return user.id
}

/* The front page is for people who are not signed in: someone signed in
   is sent to their groups instead. */
export async function redirectSignedIn(): Promise<void> {
  const user = await sessionUser(new Headers(getRequestHeaders() as HeadersInit))
  if (user) throw redirect({ to: '/groups' })
}
