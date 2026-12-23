import { createFileRoute } from '@tanstack/react-router'
import { LegalPage, pageTitle } from '#/components/LegalPage'

export const Route = createFileRoute('/docs/claude')({
  head: () => ({ meta: [{ title: pageTitle('claude') }] }),
  component: () => <LegalPage page="claude" />,
})
