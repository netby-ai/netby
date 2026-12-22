import { SignUp } from '@clerk/tanstack-react-start'
import { createFileRoute } from '@tanstack/react-router'
import { Site } from '#/components/Site'

export const Route = createFileRoute('/sign-up/$')({
  head: () => ({ meta: [{ title: 'Sign up | Netby' }] }),
  component: () => (
    <Site nav="none">
      <div className="auth">
        <SignUp signInUrl="/sign-in" fallbackRedirectUrl="/groups" />
      </div>
    </Site>
  ),
})
