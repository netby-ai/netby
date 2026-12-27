import { card, escapeHtml, fromOurPage, page, readForm, safeHeaders } from './file-confirmation'

/* /unsubscribe?t=…: the link at the bottom of the missed-message email
   (missed.ts). The token names the person; no sign-in is needed, so the
   link works from any device. A GET only asks: link scanners in mail
   services open links, and must not stop anyone's emails. A POST stops
   them: from the page's button, or from the mail app's own
   «Unsubscribe» (List-Unsubscribe-Post, RFC 8058), which posts
   `List-Unsubscribe=One-Click` from another origin. Turning them back on
   is taken only from the page itself. */

type Deps = {
  origin: string
  userOf: (token: string | null) => string | null
  stop: (userId: string) => Promise<void>
  resume: (userId: string) => Promise<void>
}

const TITLE = 'Netby emails'
const back = `<a class="link" href="/groups">Your groups</a>`

export async function serveUnsubscribe(request: Request, d: Deps): Promise<Response> {
  const url = new URL(request.url)
  const token = url.searchParams.get('t')
  const userId = d.userOf(token)
  if (!userId)
    return page(card(`<h1>This link does not work</h1><p>Open the link from the email again. If it still does not work, write to <a href="mailto:support@netby.ai">support@netby.ai</a> and we will stop the emails.</p>${back}`), 404, TITLE)
  const path = `/unsubscribe?t=${encodeURIComponent(token!)}`
  const form = (action: string, label: string, primary: boolean) =>
    `<form method="post" action="${escapeHtml(path)}"><input type="hidden" name="action" value="${action}"><button class="btn${primary ? ' btn-primary' : ''} btn-l btn-block" type="submit">${label}</button></form>`

  if (request.method === 'GET' || request.method === 'HEAD') {
    return page(
      card(
        `<p class="label">Email</p><h1>Stop emails about missed messages?</h1>` +
          `<p>Netby emails you when a message in one of your groups reaches none of your apps within 10 minutes. You will stop getting these emails for all your groups.</p>` +
          form('stop', 'Stop these emails', true) +
          `<p class="muted">Emails with sign-in codes still come when you ask for one.</p>${back}`,
      ),
      200,
      TITLE,
    )
  }
  if (request.method !== 'POST') return page(card('<h1>Not found</h1>'), 404, TITLE)

  const body = await readForm(request)
  /* The mail app's one-click: no page, just an answer. */
  if (body?.get('List-Unsubscribe') === 'One-Click') {
    await d.stop(userId)
    return new Response('Unsubscribed', { status: 200, headers: { ...safeHeaders, 'content-type': 'text/plain; charset=utf-8' } })
  }
  const action = body?.get('action')
  if (action === 'stop') {
    await d.stop(userId)
    return page(
      card(
        `<h1>You will not get these emails</h1><p>Netby will not email you when a message reaches none of your apps. Ask your agent what is new, or open your groups on netby.ai, to check.</p>` +
          form('resume', 'Turn them back on', false) +
          back,
      ),
      200,
      TITLE,
    )
  }
  if (action === 'resume' && fromOurPage(request, d.origin)) {
    await d.resume(userId)
    return page(card(`<h1>These emails are back on</h1><p>Netby will email you when a message reaches none of your apps within 10 minutes, at most once per group every 6 hours.</p>${back}`), 200, TITLE)
  }
  return page(card(`<h1>That did not work</h1><p>Open the link from the email again.</p>${back}`), 403, TITLE)
}
