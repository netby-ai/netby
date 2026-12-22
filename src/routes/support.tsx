import { createFileRoute } from '@tanstack/react-router'
import { LegalPage, pageTitle } from '#/components/LegalPage'

export const Route = createFileRoute('/support')({
  head: () => ({ meta: [{ title: pageTitle('support') }] }),
  component: () => <LegalPage page="support" />,
})
