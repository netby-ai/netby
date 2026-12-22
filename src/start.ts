import { clerkMiddleware } from '@clerk/tanstack-react-start/server'
import { createCsrfMiddleware, createStart } from '@tanstack/react-start'

/* Nothing server-only may be imported here: this module is also served to
   the browser.

   Server functions are same-origin RPC, so they get an origin check; the
   router's own page requests are navigations and are exempt. */
const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === 'serverFn',
})

export const startInstance = createStart(() => ({
  requestMiddleware: [csrfMiddleware, clerkMiddleware({ signInUrl: '/sign-in', signUpUrl: '/sign-up' })],
}))
