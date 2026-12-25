import { createFileRoute, redirect } from '@tanstack/react-router'

/* Signing in makes the account (Google or an emailed code), so there is
   no separate sign-up page any more; old links land on sign-in. */
export const Route = createFileRoute('/sign-up/$')({
  beforeLoad: ({ location }) => {
    throw redirect({ href: `/sign-in${location.searchStr ?? ''}` })
  },
})
