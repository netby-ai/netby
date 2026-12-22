import { createServerFn } from '@tanstack/react-start'
import { redirectSignedIn } from './signed-in'

/* Run by the front page's beforeLoad. */
export const landingGate = createServerFn().handler(async () => {
  await redirectSignedIn()
  return null
})
