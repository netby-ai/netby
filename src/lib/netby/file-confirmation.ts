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

/* The look of netby.ai (src/styles.css), inline: the page allows no script
   and no other style source. */
const STYLE = `
@font-face{font-family:"Instrument Sans";font-weight:400 700;font-display:swap;src:url("/fonts/instrument-sans.woff2") format("woff2")}
:root{--ink:#14161c;--ink-2:#4a4f5c;--ink-3:#6b7180;--blue:#2b5bff;--blue-text:#1f47d6;--ground:#f5f6f8;--line:rgb(20 22 28/.1);--line-strong:rgb(20 22 28/.18)}
*{box-sizing:border-box}
html,body{margin:0;background:var(--ground);color:var(--ink);font-family:"Instrument Sans",system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.55;-webkit-text-size-adjust:100%}
body{min-height:100dvh;display:flex;flex-direction:column}
header,footer{width:100%;max-width:1168px;margin:0 auto;padding:14px 24px}
header img{display:block;height:26px;width:auto}
main{flex:1;width:100%;max-width:480px;margin:0 auto;padding:32px 16px 48px;display:flex;flex-direction:column;gap:20px}
.card{background:#fff;border:1px solid var(--line);border-radius:16px;padding:24px;box-shadow:0 2px 6px rgb(20 22 28/.04),0 18px 40px rgb(20 22 28/.06)}
.label{margin:0 0 4px;font-size:13px;color:var(--ink-3)}
h1{margin:0 0 16px;font-size:24px;line-height:1.25;letter-spacing:-.02em;font-weight:650;overflow-wrap:anywhere}
dl{margin:0 0 20px;display:grid;grid-template-columns:auto 1fr;gap:8px 16px;font-size:15px}
dt{color:var(--ink-3)}
dd{margin:0;overflow-wrap:anywhere}
p{margin:0 0 14px}
.muted{color:var(--ink-3);font-size:14px}
.btn{display:block;width:100%;min-height:48px;padding:13px 16px;border:0;border-radius:10px;background:var(--ink);color:#fff;font:inherit;font-size:16px;font-weight:600;text-align:center;text-decoration:none;cursor:pointer}
.btn:hover{background:#2a2e38}
.link{display:block;text-align:center;color:var(--blue-text);font-size:15px;text-decoration:none}
.btn-light{background:#fff;color:var(--ink);border:1px solid var(--line-strong)}
.btn-light:hover{background:var(--ground)}
h2{margin:24px 0 8px;font-size:17px;line-height:1.3;font-weight:650}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:14px;background:var(--ground);border:1px solid var(--line);border-radius:6px;padding:2px 5px;overflow-wrap:anywhere}
a{color:var(--blue-text)}
.card .link{margin-top:14px}
form{margin:0 0 14px}
footer{border-top:1px solid var(--line);display:flex;flex-wrap:wrap;gap:8px 20px;padding-top:24px;padding-bottom:32px;font-size:14px}
footer a{color:var(--ink-2);text-decoration:none}
footer a:hover{color:var(--ink);text-decoration:underline}
@media (max-width:767px){header,footer{padding-left:16px;padding-right:16px}main{padding-top:20px}}
`

/* The same links as the footer of every netby.ai page (LegalPage.tsx). */
const footerHtml = `<footer><a href="/privacy">Privacy policy</a><a href="/terms">Terms of use</a><a href="/support">Support</a><a href="mailto:support@netby.ai">support@netby.ai</a></footer>`

export function page(body: string, status = 200, title = 'Netby file', head = '') {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>${head}<style>${STYLE}</style></head><body><header><a href="/"><img src="/logo.svg" alt="Netby"></a></header><main>${body}</main>${footerHtml}</body></html>`,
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
      `<h1>This file is not available</h1><p>The link may be wrong, or the file was sent to a group you are not in, or before you joined it.</p><p class="muted">Check that you are signed in with the same Netby account your assistant uses.</p><a class="btn" href="/groups">Your groups</a>`,
    ),
    404,
  )

const retryPage = (path: string, why: string) =>
  page(card(`<h1>The download did not start</h1><p>${why}</p><a class="btn" href="${path}">Try again</a><a class="link" href="/groups">Your groups</a>`), 403)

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
    return page(card(`<h1>Sign in again</h1><p>Your sign-in on this browser ended before the download started.</p><a class="btn" href="${escapeHtml(signIn)}">Sign in</a>`), 401)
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
          `<form method="post" action="${path}"><input type="hidden" name="confirm" value="${token}"><button class="btn" type="submit">Download</button></form>` +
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
