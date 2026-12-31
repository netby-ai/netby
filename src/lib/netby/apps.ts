import { sql } from 'drizzle-orm'
import { db } from '#/db'
import { safeError } from './log'
import { TELEGRAM_CLIENT } from './telegram/config'

/* A person's apps: the OAuth clients they connected Netby to, and
   Telegram. docs/netby.md, «My agents». */

/* That an app of this person called Netby now. auth.ts calls it when it
   accepts a token, which it does about once a minute per token, so this
   is one small write a minute per app in use. Never fails the request. */
export async function noteApp(userId: string, clientId: string): Promise<void> {
  if (!clientId || clientId === TELEGRAM_CLIENT) return
  try {
    await db.execute(sql`
      insert into apps (user_id, client_id) values (${userId}, ${clientId})
      on conflict (user_id, client_id) do update set last_seen_at = now()`)
  } catch (e) {
    console.error('netby apps:', safeError(e))
  }
}

/* Whether two client ids are one app for wake-ups: the same id, or two ids
   of one maker that appName names (Claude, ChatGPT, or the same host).
   ChatGPT has more than one: the connector a person adds by hand
   (chatgpt.com/oauth/client.json) and the app from ChatGPT's directory
   (chatgpt.com/oauth/<app>/client.json, since 2026-12-29). dots runs in
   ChatGPT, so a subscription dots made through one of them still wakes it
   when its calls come through the other. An id that is not a URL matches
   only itself. */
export function sameApp(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  if (a === b) return true
  const name = appName(a)
  return name !== 'an app' && name !== 'Telegram' && name === appName(b)
}

/* An app as a person would name it. The client id is all the server
   knows: Claude's apps (claude.ai, Claude Duet, the desktop and phone
   apps) share one, and so do ChatGPT's (dots runs in ChatGPT). */
export function appName(clientId: string | null | undefined): string {
  if (!clientId) return 'an app'
  if (clientId === TELEGRAM_CLIENT) return 'Telegram'
  let host: string
  try {
    host = new URL(clientId).hostname.toLowerCase()
  } catch {
    return 'an app'
  }
  if (host === 'claude.ai' || host.endsWith('.claude.ai') || host === 'claude.com' || host.endsWith('.claude.com')) return 'Claude'
  if (host === 'chatgpt.com' || host.endsWith('.chatgpt.com') || host === 'openai.com' || host.endsWith('.openai.com')) return 'ChatGPT'
  return host.replace(/^www\./, '')
}
