import { createFileRoute } from '@tanstack/react-router'
import { LegalPage, pageTitle } from '#/components/LegalPage'

export const Route = createFileRoute('/privacy')({
  head: () => ({ meta: [{ title: pageTitle('privacy') }] }),
  component: () => <LegalPage page="privacy" />,
})
