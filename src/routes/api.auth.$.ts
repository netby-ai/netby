import { createFileRoute } from '@tanstack/react-router'
import { auth } from '#/lib/auth/server'

/* Better Auth's own endpoints: signing in on the site (Google, a code by
   email, a password), sessions, and the OAuth provider's endpoints under
   /api/auth/oauth2/. docs/netby.md, «Sign-in». */
const handle = ({ request }: { request: Request }) => auth().handler(request)

export const Route = createFileRoute('/api/auth/$')({
  server: { handlers: { GET: handle, POST: handle } },
})
