import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import dns from 'node:dns'
import https from 'node:https'
import net from 'node:net'
import { USER_AGENT } from '#/lib/http/user-agent'
import { allowPrivateCallbacks } from './config'

/* One signed POST to a callback URL, as the Events extension's webhook
   delivery has it (ext-events, «Webhook security»): Standard Webhooks
   headers and HMAC-SHA256 over id.timestamp.body, the subscription id in
   X-MCP-Subscription-Id, https only, no redirects, and the address checked
   when the connection is made, so a name that resolved to a public
   address at subscribe time cannot point inside at delivery time. */

export type ErrorCategory = 'connection_refused' | 'timeout' | 'tls_error' | 'http_4xx' | 'http_5xx' | 'challenge_failed'

/* whsec_ followed by base64 of 24 to 64 bytes; the decoded bytes are the
   HMAC key. Null for anything else. */
export function secretBytes(secret: unknown): Buffer | null {
  if (typeof secret !== 'string' || !secret.startsWith('whsec_')) return null
  const b64 = secret.slice(6)
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null
  const bytes = Buffer.from(b64, 'base64')
  return bytes.length >= 24 && bytes.length <= 64 ? bytes : null
}

/* The webhook-signature header: one v1 signature per secret, space apart,
   for the grace window after a rotation. */
export function signatureHeader(webhookId: string, timestamp: number, body: string, secrets: Array<string>): string {
  return secrets
    .map((s) => `v1,${createHmac('sha256', secretBytes(s)!).update(`${webhookId}.${timestamp}.${body}`).digest('base64')}`)
    .join(' ')
}

/* High-entropy, header-safe, never derived from the event. */
export const newWebhookId = (type?: string) => `msg_${type ? `${type}_` : ''}${randomBytes(18).toString('base64url')}`

/* Addresses that are not globally routable (IANA special-purpose
   registries); a callback resolving to any of them is refused. */
const blocked4 = new net.BlockList()
for (const [net4, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const)
  blocked4.addSubnet(net4, bits, 'ipv4')
/* A separate list for IPv6: Node's BlockList matches an IPv4 address
   against IPv6 subnets as ::ffff:a.b.c.d, so ::ffff:0:0/96 in one shared
   list would refuse every IPv4 address. Mapped addresses are unwrapped and
   checked as IPv4 in addressAllowed. */
const blocked6 = new net.BlockList()
for (const [net6, bits] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64], ['2001::', 23], ['2001:db8::', 32],
  ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const)
  blocked6.addSubnet(net6, bits, 'ipv6')

export function addressAllowed(address: string): boolean {
  if (allowPrivateCallbacks()) return true
  const family = net.isIP(address)
  if (family === 4) return !blocked4.check(address, 'ipv4')
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)
    if (mapped) return !blocked4.check(mapped[1]!, 'ipv4')
    /* Only global unicast (2000::/3) beyond the blocks above. */
    return /^[23]/i.test(address.replace(/^0+/, '')) && !blocked6.check(address, 'ipv6')
  }
  return false
}

class BlockedAddress extends Error {
  code = 'EBLOCKEDADDRESS'
}

/* dns.lookup with the check in it: the socket connects to the address
   checked here, and TLS still names the host (SNI and Host). */
export const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { all: true, family: options.family ?? 0 }, (err, addresses) => {
    if (err) return callback(err, '', 0)
    if (!addresses.length || addresses.some((a) => !addressAllowed(a.address))) return callback(new BlockedAddress(`${hostname} resolves to an address that is not allowed`), '', 0)
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: Array<dns.LookupAddress>) => void)(null, addresses)
    callback(null, addresses[0]!.address, addresses[0]!.family)
  })
}

/* Callback URLs must be https, with no credentials in them; a host given
   as an address is checked here, since no lookup happens for it. */
export function callbackUrlProblem(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2048) return 'delivery.url must be an https URL'
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'delivery.url must be an https URL'
  }
  if (url.protocol !== 'https:') return 'delivery.url must use https'
  if (url.hash) return 'delivery.url must not carry a fragment'
  if (url.username || url.password) return 'delivery.url must not carry credentials'
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host) && !addressAllowed(host)) return 'delivery.url points at an address that is not allowed'
  return null
}

const TIMEOUT_MS = 5_000
const MAX_RESPONSE = 16_384

export type PostResult = { ok: true; status: number; text: string } | { ok: false; status?: number; error: ErrorCategory }

export async function postSigned(
  url: string,
  body: string,
  opts: { subscriptionId: string; webhookId: string; secrets: Array<string> },
): Promise<PostResult> {
  const problem = callbackUrlProblem(url)
  if (problem) return { ok: false, error: 'connection_refused' }
  const timestamp = Math.floor(Date.now() / 1000)
  return new Promise<PostResult>((resolve) => {
    let deadline: ReturnType<typeof setTimeout> | undefined
    const finish = (result: PostResult) => { if (deadline) clearTimeout(deadline); resolve(result) }
    const req = https.request(
      url,
      {
        method: 'POST',
        lookup: guardedLookup,
        agent: false,
        timeout: TIMEOUT_MS,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'user-agent': USER_AGENT,
          'webhook-id': opts.webhookId,
          'webhook-timestamp': String(timestamp),
          'webhook-signature': signatureHeader(opts.webhookId, timestamp, body, opts.secrets),
          'x-mcp-subscription-id': opts.subscriptionId,
        },
      },
      (res) => {
        const chunks: Array<Buffer> = []
        let size = 0
        res.on('data', (c: Buffer) => {
          size += c.length
          if (size <= MAX_RESPONSE) chunks.push(c)
          else req.destroy(Object.assign(new Error('response too large'), { code: 'EMSGSIZE' }))
        })
        res.on('end', () => {
          const status = res.statusCode ?? 0
          const text = Buffer.concat(chunks).toString('utf8')
          if (status >= 200 && status < 300) finish({ ok: true, status, text })
          else finish({ ok: false, status, error: status >= 500 ? 'http_5xx' : 'http_4xx' })
        })
        res.on('error', () => finish({ ok: false, error: 'connection_refused' }))
      },
    )
    // Socket timeout alone only limits inactivity; a slow trickle could hold a worker forever.
    deadline = setTimeout(() => req.destroy(Object.assign(new Error('absolute timeout'), { code: 'ETIMEDOUT' })), TIMEOUT_MS)
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })))
    req.on('error', (e: NodeJS.ErrnoException) => finish({ ok: false, error: categoryOf(e) }))
    req.end(body)
  })
}

function categoryOf(e: NodeJS.ErrnoException): ErrorCategory {
  const code = e.code ?? ''
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 'timeout'
  if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_SSL/i.test(code)) return 'tls_error'
  return 'connection_refused'
}

/* The verification handshake: a signed challenge the endpoint must echo
   in a 2xx body before anything else is delivered to it. Null on success. */
export async function verifyEndpoint(url: string, subscriptionId: string, secret: string): Promise<ErrorCategory | null> {
  const challenge = randomBytes(24).toString('base64url')
  const res = await postSigned(url, JSON.stringify({ type: 'verification', challenge }), {
    subscriptionId,
    webhookId: newWebhookId('verification'),
    secrets: [secret],
  })
  if (!res.ok) return res.status ? 'challenge_failed' : res.error
  let echoed: unknown
  try {
    echoed = (JSON.parse(res.text) as { challenge?: unknown }).challenge
  } catch {
    return 'challenge_failed'
  }
  if (typeof echoed !== 'string') return 'challenge_failed'
  const a = Buffer.from(echoed)
  const b = Buffer.from(challenge)
  return a.length === b.length && timingSafeEqual(a, b) ? null : 'challenge_failed'
}
