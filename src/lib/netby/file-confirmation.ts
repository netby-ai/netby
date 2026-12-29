import UI from '../ui-css.gen'

/* The browser side of a file sent in a group: /files/<id>, the link an
   assistant gives its person. A GET shows what the file is and a button;
   only the signed-in member's own POST from that page receives the bytes.
   docs/netby.md, «Files». */

export type ConfirmFile = { id: string; groupId: string; name: string; size: number; sealed?: boolean; sentAt?: string; group?: string; from?: string }

type FileConfirmation = {
  origin: string
  browserUser: () => Promise<string | null>
  find: (fileId: string, userId: string) => Promise<ConfirmFile | null>
  read: (file: ConfirmFile) => Promise<Uint8Array>
  /* The member has the file: it counts toward deleting it (content.ts). */
  downloaded?: (fileId: string, userId: string) => Promise<void>
  approve: (fileId: string, userId: string) => string
  approved: (token: string, fileId: string, userId: string) => boolean
}

export const safeHeaders = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
} as const

export function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

const size = (n: number) => (n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC'

/* The look of netby.ai, inline: the page allows no script and no other
   style source. The tokens and parts are src/ui.css itself, the same file
   the React pages load; below it, the frame of these pages (header, one
   card in the middle, footer), drawn as Site.tsx draws it. */
const STYLE =
  UI +
  `
body{min-height:100dvh;display:flex;flex-direction:column}
.top,.bottom{width:100%;max-width:calc(var(--page) + 48px);margin:0 auto;padding:14px 24px}
.top img{display:block;height:26px;width:auto}
main{flex:1}
main .card{display:grid;gap:var(--s-4)}
main .card h1{font-size:var(--text-title);overflow-wrap:anywhere}
main .card h2{font-size:var(--text-m);margin-top:var(--s-2)}
main form{margin:0}
dl{margin:0;display:grid;grid-template-columns:auto 1fr;gap:8px 16px;font-size:15px}
dt{color:var(--ink-3)}
dd{margin:0;overflow-wrap:anywhere}
.link{display:block;text-align:center;font-size:15px;text-decoration:none}
.bottom{margin-top:var(--s-8);border-top:1px solid var(--line);display:flex;flex-wrap:wrap;align-items:center;gap:12px 24px;padding-top:28px;padding-bottom:40px;font-size:var(--text-s)}
.bottom img{height:18px;width:auto;display:block}
.bottom nav{display:flex;flex-wrap:wrap;gap:8px 20px;margin-left:auto}
.bottom a{color:var(--ink-2);text-decoration:none}
.bottom a:hover{color:var(--ink);text-decoration:underline}
@media (max-width:767px){.top,.bottom{padding-left:16px;padding-right:16px}.bottom nav{margin-left:0;width:100%}}
`

/* The same links as the footer of every netby.ai page (Site.tsx). */
const footerHtml = `<footer class="bottom"><a href="/"><img src="/logo.svg" alt="Netby"></a><nav aria-label="About Netby"><a href="/how">How it works</a><a href="/demo">Demo</a><a href="/docs/claude">Docs</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/support">Support</a><a href="https://github.com/netby-ai/netby">GitHub</a></nav></footer>`

export function page(body: string, status = 200, title = 'Netby file', head = '') {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>${head}<style>${STYLE}</style></head><body><header class="top"><a href="/"><img src="/logo.svg" alt="Netby"></a></header><main><div class="center">${body}</div></main>${footerHtml}</body></html>`,
    {
      status,
      headers: {
        ...safeHeaders,
        /* same-origin, not no-referrer: under no-referrer a browser sends
           the form's POST with Origin: null, and every confirmation was
           refused (2026-12-18). */
        'referrer-policy': 'same-origin',
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      },
    },
  )
}

export const card = (inner: string) => `<div class="card">${inner}</div>`

const notFoundPage = () =>
  page(
    card(
      `<h1>This file is not available</h1><p>The link may be wrong, or the file was sent to a group you are not in, or before you joined it.</p><p class="muted">Check that you are signed in with the same Netby account your assistant uses.</p><a class="btn btn-primary btn-l btn-block" href="/groups">Your groups</a>`,
    ),
    404,
  )

const retryPage = (path: string, why: string) =>
  page(card(`<h1>The download did not start</h1><p>${why}</p><a class="btn btn-primary btn-l btn-block" href="${path}">Try again</a><a class="link" href="/groups">Your groups</a>`), 403)

/* Whether a POST comes from our own page. Sec-Fetch-Site is what current
   browsers send and the most direct answer; without it, the Origin. The
   signed token in the form, bound to this person and file, is the other
   half of the check. */
export function fromOurPage(request: Request, origin: string): boolean {
  const site = request.headers.get('sec-fetch-site')
  if (site) return site === 'same-origin'
  return request.headers.get('origin') === origin
}

export async function readForm(request: Request): Promise<URLSearchParams | null> {
  const reader = request.body?.getReader()
  if (!reader) return null
  let length = 0
  let form = ''
  const decoder = new TextDecoder()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.byteLength
    if (length > 4096) {
      await reader.cancel()
      return null
    }
    form += decoder.decode(value, { stream: true })
  }
  return new URLSearchParams(form + decoder.decode())
}

/* GET (including a preview crawler) never reads file bytes. Only the signed-in
   member's same-origin form POST can receive the opaque attachment. */
export async function serveFileConfirmation(request: Request, fileId: string, d: FileConfirmation): Promise<Response> {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(fileId) || request.headers.has('authorization')) return notFoundPage()
  const path = `/files/${fileId}`
  const signIn = `/sign-in?redirect_url=${encodeURIComponent(new URL(path, d.origin).href)}`
  const userId = await d.browserUser()
  if (!userId) {
    /* Straight to sign-in, which comes back here. */
    if (request.method === 'GET' || request.method === 'HEAD') return new Response(null, { status: 303, headers: { ...safeHeaders, location: signIn } })
    return page(card(`<h1>Sign in again</h1><p>Your sign-in on this browser ended before the download started.</p><a class="btn btn-primary btn-l btn-block" href="${escapeHtml(signIn)}">Sign in</a>`), 401)
  }
  const file = await d.find(fileId, userId)
  if (!file) return notFoundPage()

  if (request.method === 'GET' || request.method === 'HEAD') {
    const token = escapeHtml(d.approve(fileId, userId))
    const rows: Array<[string, string]> = [
      ['Size', size(file.size)],
      ...(file.from ? [['From', file.from] as [string, string]] : []),
      ...(file.group ? [['Group', file.group] as [string, string]] : []),
      ...(file.sentAt ? [['Sent', when(file.sentAt)] as [string, string]] : []),
    ]
    return page(
      card(
        `<p class="label">A file sent in your Netby group</p><h1>${escapeHtml(file.name)}</h1><dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`).join('')}</dl>` +
          `<form method="post" action="${path}"><input type="hidden" name="confirm" value="${token}"><button class="btn btn-primary btn-l btn-block" type="submit">Download</button></form>` +
          `<p class="muted">Download files only from people you trust. On iPhone the file goes to Files, in Downloads. If nothing happens here, open this link in Safari.</p>` +
          `<a class="link" href="/groups">Your groups</a>`,
      ),
    )
  }

  if (request.method !== 'POST') return notFoundPage()
  if (!fromOurPage(request, d.origin) || !/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('content-type') ?? '')) {
    return retryPage(path, 'The request did not come from the download page. Open the page again and tap Download.')
  }
  const form = await readForm(request)
  const token = form?.get('confirm')
  if (!token || !d.approved(token, fileId, userId)) {
    return retryPage(path, 'The download page was open too long, or it was opened with another account. Open it again and tap Download within 15 minutes.')
  }
  const bytes = await d.read(file)
  await d.downloaded?.(file.id, userId)
  return new Response(new Uint8Array(bytes), {
    headers: {
      ...safeHeaders,
      'referrer-policy': 'no-referrer',
      'content-type': 'application/octet-stream',
      'content-length': String(bytes.length),
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`,
      'content-security-policy': "default-src 'none'; sandbox",
    },
  })
}
