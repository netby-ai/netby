import { SignIn } from '@clerk/tanstack-react-start'
import { createFileRoute } from '@tanstack/react-router'
import { Site } from '#/components/Site'

export const Route = createFileRoute('/sign-in/$')({
  head: () => ({ meta: [{ title: 'Sign in | Netby' }] }),
  component: () => (
    <Site nav="none">
      <div className="auth">
        <SignIn signUpUrl="/sign-up" fallbackRedirectUrl="/groups" />
      </div>
    </Site>
  ),
})
