import { createHash } from 'node:crypto'
import { netbyResourceUrl, sealKey } from '../config'

/* Telegram's bot, a client people use by hand (docs/netby.md,
   «Telegram»). Set TELEGRAM_BOT_TOKEN (from BotFather) to turn it on;
   without it nothing here runs and the rest of Netby works. */

export const telegramToken = (): string | null => process.env.TELEGRAM_BOT_TOKEN?.trim() || null
export const telegramEnabled = () => !!telegramToken()

/* The secret Telegram sends back with every update
   (X-Telegram-Bot-Api-Secret-Token), derived from SEAL_KEY so there is no
   second secret to set. Telegram takes only A-Z a-z 0-9 _ -: hex is. */
export function telegramWebhookSecret(): string {
  return createHash('sha256').update(`telegram-webhook:${sealKey()}`).digest('hex')
}

/* Where updates come in: the site the MCP server is on, at /telegram/webhook. */
export const telegramWebhookUrl = () => new URL('/telegram/webhook', netbyResourceUrl().origin).href

/* The Bot API. TELEGRAM_API_URL points the check script at a stand-in on
   this machine; production ignores it. */
export function telegramApiBase(): string {
  const test = process.env.TELEGRAM_API_URL
  if (test && process.env.NODE_ENV !== 'production') return test.replace(/\/+$/, '')
  return 'https://api.telegram.org'
}

/* The app id Telegram's reads are marked with (inbox_reads.client_id), as
   an OAuth client's id is for an agent. */
export const TELEGRAM_CLIENT = 'telegram'

/* The Netby account of a Telegram account that is not linked to one. */
export const telegramUserIdOf = (telegramUserId: number) => `telegram:${telegramUserId}`
export const isTelegramOnly = (userId: string) => userId.startsWith('telegram:')
