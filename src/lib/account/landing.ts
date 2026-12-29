import { createServerFn } from '@tanstack/react-start'
import { redirectSignedIn } from './signed-in'

/* Run by the front page's beforeLoad: someone signed in goes to their
   groups; for a visitor it gives the Telegram bot's username, so the page
   can offer Telegram to people without an agent (null when the bot is off). */
export const landingGate = createServerFn().handler(async () => {
  await redirectSignedIn()
  const { botUsername } = await import('#/lib/netby/telegram/api')
  const bot = await botUsername().catch(() => null)
  return { bot }
})

/* The Telegram bot's username for /how and the footer's Telegram link, or
   null when the bot is off. */
export const telegramBot = createServerFn().handler(async () => {
  const { botUsername } = await import('#/lib/netby/telegram/api')
  const bot = await botUsername().catch(() => null)
  return { bot }
})
