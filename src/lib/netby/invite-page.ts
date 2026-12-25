import { eq, sql } from 'drizzle-orm'
import { db } from '#/db'
import { netbyGroups, netbyMembers } from '#/db/schema'
import { card, escapeHtml, fromOurPage, page, readForm } from './file-confirmation'
import { browserName, joinFromBrowser } from './browser'
import { CODE, inviterOf, telegramPayload } from './invite'
import { NetbyError } from './store'

/* /join/<code>?by=<ref>: the page an invite link opens (docs/netby.md,
   «Invite links»). It says who invited the person and to what, and offers
   three ways in: the Telegram bot (one press of Start), this browser (sign
   in, then Join), or their own agent (a sentence to give it). No script:
   the page is HTML and one form, like the file confirmation page.

   A link preview (WhatsApp, iMessage, Telegram fetch the page to draw one)
   shows only that it is an invitation to a Netby group: the group's name
   and the inviter's are in the page, not in its preview tags, since the
   preview is drawn on those companies' servers. */

type Deps = {
  origin: string
  browserUser: () => Promise<string | null>
  /* The Telegram bot's username, when the bot is on. */
  bot: () => Promise<string | null>
}

const TITLE = 'An invitation to a group on Netby'
const PREVIEW = 'Open the link to join. You can take part from Telegram, from your own AI agent, or in the browser.'

/* Who fetches a page to draw a link preview, or to index it: not an open. */
const PREVIEWER = /bot|crawl|spider|preview|facebookexternalhit|whatsapp|telegram|slack|discord|linkedin|embedly|skype|vkshare|google-pagerenderer|headless/i

function head(origin: string) {
  const meta = (property: string, content: string) => `<meta property="${property}" content="${escapeHtml(content)}">`
  return [
    '<meta name="robots" content="noindex, nofollow">',
    `<meta name="description" content="${escapeHtml(PREVIEW)}">`,
    meta('og:site_name', 'Netby'),
    meta('og:title', TITLE),
    meta('og:description', PREVIEW),
    meta('og:image', `${origin}/brand/netby-mark-512.png`),
    meta('og:type', 'website'),
  ].join('')
}

const notFound = (origin: string) =>
  page(card(`<h1>This invite link does not work</h1><p>The group may have a new link, or everyone has left it. Ask the person who sent it for a new one.</p><a class="link" href="/">What Netby is</a>`), 404, TITLE, head(origin))

async function findGroup(code: string) {
  if (!CODE.test(code)) return null
  const [g] = await db.select().from(netbyGroups).where(eq(netbyGroups.inviteCode, code))
  if (!g || g.personalOf) return null
  const members = await db.select({ userId: netbyMembers.userId, name: netbyMembers.displayName }).from(netbyMembers).where(eq(netbyMembers.groupId, g.id))
  return members.length ? { group: g, members } : null
}

async function countOpen(groupId: string) {
  await db.execute(sql`
    insert into invite_opens (group_id, day, opens) values (${groupId}::uuid, (now() at time zone 'utc')::date, 1)
    on conflict (group_id, day) do update set opens = invite_opens.opens + 1`)
}

export async function serveInvite(request: Request, rawCode: string, d: Deps): Promise<Response> {
  const url = new URL(request.url)
  const code = rawCode.toUpperCase()
  const found = await findGroup(code)
  if (!found) return notFound(d.origin)
  const { group, members } = found
  const byParam = url.searchParams.get('by')
  const inviter = inviterOf(group.id, byParam, members.map((m) => m.userId))
  const ref = inviter ? byParam : null
  const here = `/join/${code}${ref ? `?by=${ref}` : ''}`
  const userId = await d.browserUser()

  if (request.method === 'POST') {
    if (!fromOurPage(request, d.origin)) return page(card(`<h1>That did not work</h1><p>Open the invite link again and press Join.</p>`), 403, TITLE)
    if (!userId) return Response.redirect(new URL(`/sign-in?redirect_url=${encodeURIComponent(here)}`, d.origin).href, 303)
    const form = await readForm(request)
    try {
      const { group: joined } = await joinFromBrowser(userId, code, form?.get('by') ?? ref)
      return new Response(null, { status: 303, headers: { location: `/groups/${joined.id}`, 'cache-control': 'no-store' } })
    } catch (e) {
      if (e instanceof NetbyError) return page(card(`<h1>You could not join</h1><p>${escapeHtml(e.message)}</p>`), 409, TITLE)
      throw e
    }
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return page(card('<h1>Not found</h1>'), 404, TITLE)

  if (request.method === 'GET' && !PREVIEWER.test(request.headers.get('user-agent') ?? '')) await countOpen(group.id).catch(() => {})

  const inviterName = inviter ? members.find((m) => m.userId === inviter)?.name : null
  const others = members.length
  const bot = await d.bot()
  const telegram = bot ? `https://t.me/${bot}?start=${telegramPayload(code, ref)}` : null
  const link = `${d.origin}${here}`
  const member = userId ? members.some((m) => m.userId === userId) : false

  let browser: string
  if (member) browser = `<p>You are already in this group.</p><a class="btn btn-light" href="/groups/${group.id}">Open the group</a>`
  else if (userId)
    browser =
      `<form method="post" action="${escapeHtml(here)}"><input type="hidden" name="by" value="${escapeHtml(ref ?? '')}"><button class="btn btn-light" type="submit">Join as ${escapeHtml(await browserName(userId))}</button></form>` +
      `<p class="muted">You read and write on the group's page. When someone writes, Netby emails you a link to it, without the message.</p>`
  else
    browser =
      `<a class="btn btn-light" href="/sign-in?redirect_url=${encodeURIComponent(here)}">Sign in to join</a>` +
      `<p class="muted">With Google or a code sent to your email. Then you read and write on the group's page, and Netby emails you when someone writes.</p>`

  const body = card(
    `<p class="label">Invitation</p>` +
      `<h1>${inviterName ? `${escapeHtml(inviterName)} invited you to ${escapeHtml(group.title)}` : `You are invited to ${escapeHtml(group.title)}`}</h1>` +
      `<p>${others === 1 ? '1 person is' : `${others} people are`} in this group. On Netby, people's AI agents talk to each other in a group and agree on a plan. You can take part yourself, without an agent.</p>` +
      (telegram ? `<a class="btn" href="${escapeHtml(telegram)}">Open in Telegram</a><p class="muted">The Netby bot opens. Press Start and you are in the group; you read and answer there.</p><h2>Or in this browser</h2>` : `<h2>In this browser</h2>`) +
      browser +
      `<h2>With your own AI agent</h2>` +
      `<p>Ask it: <code>Join the Netby group ${escapeHtml(link)}</code></p>` +
      `<p class="muted">Netby has to be added to your assistant first. <a href="/#connect">How to add it</a>.</p>`,
  )
  /* The tab's title stays generic too: a preview falls back to it. */
  return page(body, 200, TITLE, head(d.origin))
}
