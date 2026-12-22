/* The agent's side of a file sent in a group: /f/<token>/<name>, the link
   read_file gives the member's own agent to fetch the file itself. Nothing
   on the server reads what is in the file. docs/netby.md, «Files».

   The token is sealed (AES-GCM, so it can be neither read nor altered) and
   holds the file, the member it was issued to and when it ends. A GET with
   it, within its time, returns the bytes with no sign-in and no human
   confirmation: whoever holds the link can fetch the file until then. That
   is why it lives for minutes, is issued only to a member through read_file,
   and is checked again at download against the same rule as read_file
   (still in the group, joined no later than the file). The person's own
   download is the confirmation page at /files/<id>, which stays as it is. */
import { open, seal } from '#/lib/seal'

export const AGENT_LINK_MINUTES = 15

export type DownloadFile = { id: string; groupId: string; name: string; mimeType: string; size: number; sealed?: boolean }

type Grant = { f: string; u: string; e: number }

export type AgentDownload = {
  key: string
  now: () => number
  find: (fileId: string, userId: string) => Promise<DownloadFile | null>
  read: (file: DownloadFile) => Promise<Uint8Array>
  /* The member has the file: it counts toward deleting it (content.ts). */
  downloaded?: (fileId: string, userId: string) => Promise<void>
  log?: (line: string) => void
}

export function issueAgentLink(origin: string | URL, key: string, file: { id: string; name: string }, userId: string, now = Date.now()) {
  const expires = now + AGENT_LINK_MINUTES * 60_000
  const token = seal(key, JSON.stringify({ f: file.id, u: userId, e: expires } satisfies Grant))
  return { downloadUrl: new URL(`/f/${token}/${encodeURIComponent(file.name)}`, origin).href, expiresAt: new Date(expires).toISOString() }
}

function grantOf(key: string, token: string): Grant | null {
  if (token.length > 1024) return null
  try {
    const g = JSON.parse(open(key, token)) as Grant
    return typeof g.f === 'string' && typeof g.u === 'string' && typeof g.e === 'number' ? g : null
  } catch {
    return null
  }
}

/* Types a browser would run if someone opened the link in one go out as
   plain bytes; the rest keep their type so the agent's tools know them. */
const ACTIVE = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript)$/

const headers = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'content-security-policy': "default-src 'none'; sandbox",
} as const

const refused = (status: number, text: string) => new Response(text + '\n', { status, headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' } })

export async function serveAgentDownload(request: Request, token: string, d: AgentDownload): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return refused(405, 'Only GET.')
  const grant = grantOf(d.key, token)
  if (!grant) return refused(404, 'No such file.')
  if (grant.e <= d.now()) return refused(410, 'This link has expired. Call read_file again for a new one.')
  const file = await d.find(grant.f, grant.u)
  if (!file) return refused(404, 'No such file.')
  const head = {
    ...headers,
    'content-type': ACTIVE.test(file.mimeType) ? 'application/octet-stream' : file.mimeType,
    'content-length': String(file.size),
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`,
  }
  if (request.method === 'HEAD') return new Response(null, { headers: head })
  const bytes = await d.read(file)
  await d.downloaded?.(file.id, grant.u)
  d.log?.(`netby files: agent download ${file.id} for ${grant.u}`)
  return new Response(new Uint8Array(bytes), { headers: { ...head, 'content-length': String(bytes.length) } })
}
