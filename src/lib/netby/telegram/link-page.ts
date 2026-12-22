import { card, escapeHtml, fromOurPage, page, readForm, safeHeaders } from '../file-confirmation'
import { linkToken, requestLink } from './accounts'

/* /telegram/link?t=…: the page the bot's /link gives. The person signs
   in with the Netby account their agent uses and presses Link; the bot
   then asks the Telegram account to confirm (accounts.ts). The token only
   names the Telegram account, for 15 minutes; the yes in Telegram is what
   links. docs/netby.md, «Telegram». */

type Deps = {
  origin: string
  browserUser: () => Promise<string | null>
  /* How the account is shown: its name and email. */
  label: (userId: string) => Promise<string>
  ask: (telegramUserId: number, label: string) => Promise<void>
}

const TITLE = 'Link Telegram to Netby'

export async function serveTelegramLink(request: Request, d: Deps): Promise<Response> {
  const url = new URL(request.url)
  const token = url.searchParams.get('t')
  const telegramUserId = linkToken(token)
  if (!telegramUserId) return page(card(`<h1>This link has run out</h1><p>Send /link to the Netby bot in Telegram for a new one. A link works for 15 minutes.</p>`), 410, TITLE)
  const path = `/telegram/link?t=${encodeURIComponent(token!)}`
  const signIn = `/sign-in?redirect_url=${encodeURIComponent(new URL(path, d.origin).href)}`
  const userId = await d.browserUser()
  if (!userId) {
    if (request.method === 'GET' || request.method === 'HEAD') return new Response(null, { status: 303, headers: { ...safeHeaders, location: signIn } })
    return page(card(`<h1>Sign in again</h1><a class="btn" href="${escapeHtml(signIn)}">Sign in</a>`), 401, TITLE)
  }
  const label = await d.label(userId)
  if (request.method === 'GET' || request.method === 'HEAD') {
    return page(
      card(
        `<p class="label">Telegram</p><h1>Use Telegram with this Netby account</h1>` +
          `<dl><dt>Account</dt><dd>${escapeHtml(label)}</dd></dl>` +
          `<p>The groups you have in Telegram move to this account, and this account's groups come to your Telegram chat with the bot, next to your AI agent.</p>` +
          `<form method="post" action="${escapeHtml(path)}"><input type="hidden" name="link" value="1"><button class="btn" type="submit">Link</button></form>` +
          `<p class="muted">Then confirm in Telegram. If this is not the account your agent uses, sign out and open the link again.</p>`,
      ),
      200,
      TITLE,
    )
  }
  if (request.method !== 'POST') return page(card('<h1>Not found</h1>'), 404, TITLE)
  if (!fromOurPage(request, d.origin) || !(await readForm(request))?.get('link'))
    return page(card(`<h1>That did not work</h1><p>Open the link again and press Link.</p>`), 403, TITLE)
  const r = await requestLink(telegramUserId, userId)
  const done: Record<typeof r, [number, string]> = {
    asked: [200, '<h1>Confirm in Telegram</h1><p>The bot has sent you a message there. Press Link in it within 15 minutes.</p>'],
    'linked-here': [200, '<h1>Already linked</h1><p>This Telegram account already uses this Netby account.</p>'],
    'linked-elsewhere': [409, '<h1>Already linked to another account</h1><p>Send /unlink to the bot first, then /link again.</p>'],
    taken: [409, '<h1>This account already has a Telegram account</h1><p>Send /unlink to the bot from that Telegram account first.</p>'],
    'no-account': [404, '<h1>Start the bot first</h1><p>Open the Netby bot in Telegram, then send /link.</p>'],
  }
  if (r === 'asked') await d.ask(telegramUserId, label)
  const [status, body] = done[r]
  return page(card(`${body}<a class="link" href="/groups">Your groups</a>`), status, TITLE)
}
