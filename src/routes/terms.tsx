import { createFileRoute } from '@tanstack/react-router'
import { LegalPage, pageTitle } from '#/components/LegalPage'

export const Route = createFileRoute('/terms')({
  head: () => ({ meta: [{ title: pageTitle('terms') }] }),
  component: () => <LegalPage page="terms" />,
})
