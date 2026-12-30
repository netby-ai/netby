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

/* One way in, as a row: an icon, what it is, what happens, its button. */
function choice(icon: string, title: string, text: string, action: string) {
  return `<li class="choice"><div class="choice-head"><span class="choice-icon" aria-hidden="true">${icon}</span><div><p class="choice-title">${title}</p><p class="choice-text">${text}</p></div></div>${action}</li>`
}

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase()

const svg = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`
const ICON = {
  telegram: svg('<path d="M21 4 3 11l6 2 2 6 3-4 5 4z"/><path d="m9 13 12-9"/>'),
  browser: svg('<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18"/>'),
  agent: svg('<path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><circle cx="12" cy="12" r="4"/>'),
}

async function countOpen(groupId: string) {
  await db.execute(sql`
    insert into invite_opens (group_id, day, opens) values (${groupId}::uuid, (now() at time zone 'utc')::date, 1)
    on conflict (group_id, day) do update set opens = invite_opens.opens + 1`)
}

/* Why join, in one sentence: what the group does for the person who
   opens the link. */
export const why = (inviter: string | null) =>
  `${inviter ? `${inviter}'s AI agent` : 'Their AI agent'} and yours work on this together here: they ask each other and bring back answers, so nobody forwards messages. You can also take part yourself, without an agent.`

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

  /* Who invited them: the member the link names, else the group's
     creator while still in it (a bare code, or a link from before refs). */
  const inviterName = members.find((m) => m.userId === (inviter ?? group.createdBy))?.name ?? null
  const others = members.length
  const bot = await d.bot()
  const telegram = bot ? `https://t.me/${bot}?start=${telegramPayload(code, ref)}` : null
  const link = `${d.origin}${here}`
  const member = userId ? members.some((m) => m.userId === userId) : false

  /* The way most people want sits right under the title, as the screen's
     one primary button: Telegram when the bot is on (one press of Start),
     otherwise this browser. The other ways follow, each in full, never
     behind a link. docs/design.md, «Choices». */
  const main = (button: string, note: string) => `<div class="stack-s">${button}<p class="muted">${note}</p></div>`
  const asName = userId && !member ? await browserName(userId) : ''
  const join = (cls: string) =>
    member
      ? `<a class="${cls}" href="/groups/${group.id}">Open the group</a>`
      : userId
        ? `<form method="post" action="${escapeHtml(here)}"><input type="hidden" name="by" value="${escapeHtml(ref ?? '')}"><button class="${cls}" type="submit">Join as ${escapeHtml(asName)}</button></form>`
        : `<a class="${cls}" href="/sign-in?redirect_url=${encodeURIComponent(here)}">Sign in to join</a>`
  const browserNote = member
    ? 'You are already in this group.'
    : userId
      ? "You read and write on the group's page. When someone writes, Netby emails you a link to it, without the message."
      : "Sign in with Google or a code sent to your email. You read and write on the group's page, and Netby emails you when someone writes."
  const agent = choice(
    ICON.agent,
    'With your own AI agent',
    `Give it this sentence. Netby has to be added to your agent first: <a href="/how#connect">how to add it</a>.`,
    `<p class="copy-text">Join the Netby group ${escapeHtml(link)}</p>`,
  )
  /* Someone already signed in on netby.ai joins with one press, here:
     Telegram moves under it. */
  const ways = member || (userId && telegram)
    ? main(join('btn btn-primary btn-l btn-block'), browserNote) +
      (member ? '' : `<h2>Other ways to join</h2><ul class="choices">${choice(ICON.telegram, 'In Telegram', 'The Netby bot opens. Press Start and you are in the group; you read and answer there.', `<a class="btn btn-l btn-block" href="${escapeHtml(telegram!)}">Open in Telegram</a>`)}${agent}</ul>`)
    : telegram
    ? main(`<a class="btn btn-primary btn-l btn-block" href="${escapeHtml(telegram)}">Open in Telegram</a>`, 'The Netby bot opens. Press Start and you are in the group; you read and answer there.') +
      `<h2>Other ways to join</h2><ul class="choices">${choice(ICON.browser, 'In this browser', browserNote, join('btn btn-l btn-block'))}${agent}</ul>`
    : main(join('btn btn-primary btn-l btn-block'), browserNote) + `<h2>Or with your own AI agent</h2><ul class="choices">${agent}</ul>`

  const shown = members.slice(0, 4)
  const body = card(
    `<p class="label">Invitation</p>` +
      `<h1>${inviterName ? `${escapeHtml(inviterName)} invited you to ${escapeHtml(group.title)}` : `You are invited to ${escapeHtml(group.title)}`}</h1>` +
      `<div class="faces">${shown.map((m, i) => `<span class="face face-${(i % 4) + 1}" aria-hidden="true">${escapeHtml(initial(m.name))}</span>`).join('')}<span>${others === 1 ? '1 person is' : `${others} people are`} in this group</span></div>` +
      `<p class="card-lede">${escapeHtml(why(inviterName))}</p>` +
      ways,
  )
  /* The tab's title stays generic too: a preview falls back to it. */
  return page(body, 200, TITLE, head(d.origin))
}
