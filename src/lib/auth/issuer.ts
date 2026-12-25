import { decodeJwt } from 'jose'
import { alert } from '#/lib/netby/alerts'
import { netbyResourceUrl } from '#/lib/netby/config'
import { AUTH_BASE_PATH, authBaseUrl, authIssuer, ISSUER_PATHS, PROVIDER_PATHS } from './config'
import { auth } from './server'

/* Server only: the issuer's public face (docs/netby.md, «Sign-in»).

   Clients know Netby's authorization server by the addresses Clerk had on
   clerk.netby.ai: /oauth/authorize, /oauth/token, /oauth/token/revoke and
   /.well-known/jwks.json, with the metadata at
   /.well-known/oauth-authorization-server. ChatGPT's plugin package names
   the first two (docs/submission.md). Better Auth's own endpoints are under
   /api/auth/oauth2/; these functions answer the old addresses with them, so
   the addresses stay the same whoever serves them. */

type Which = keyof typeof ISSUER_PATHS

const providerUrl = (which: Which) => `${authBaseUrl()}${AUTH_BASE_PATH}${PROVIDER_PATHS[which]}`
const issuerUrl = (which: Which) => `${authIssuer()}${ISSUER_PATHS[which]}`

/* RFC 8414 metadata, Better Auth's own with the four addresses above put
   back. Claude picks CIMD only when it sees
   client_id_metadata_document_supported and "none" among the token
   endpoint's auth methods (public clients); both come from the CIMD
   plugin, and the check script tests them. */
export async function issuerMetadata(): Promise<Record<string, unknown>> {
  const meta = (await auth().api.getOAuthServerConfig()) as unknown as Record<string, unknown>
  const out: Record<string, unknown> = { ...meta, issuer: authIssuer() }
  const swap: Array<[string, Which]> = [
    ['authorization_endpoint', 'authorize'],
    ['token_endpoint', 'token'],
    ['revocation_endpoint', 'revoke'],
    ['jwks_uri', 'jwks'],
  ]
  for (const [field, which] of swap) out[field] = issuerUrl(which)
  /* No dynamic registration: clients come by CIMD. */
  delete out.registration_endpoint
  return out
}

export async function issuerMetadataResponse(): Promise<Response> {
  return Response.json(await issuerMetadata(), {
    headers: { 'cache-control': 'public, max-age=3600', 'access-control-allow-origin': '*' },
  })
}

/* Answers one of the old addresses with Better Auth's endpoint: same
   method, query, headers and body (and a resource, below). A redirect to one of this app's own
   pages (the sign-in page, the consent page) is made absolute, because the
   browser is on the issuer's host and the pages are on netby.ai. */
export async function forwardToProvider(request: Request, which: Which): Promise<Response> {
  const incoming = new URL(request.url)
  const target = new URL(providerUrl(which))
  target.search = incoming.search
  /* /mcp is the only resource this server issues tokens for. A client that
     names none (OpenAI's plugin portal did, 2026-12-18) is given it, so
     its token is a JWT for /mcp like every other, not an opaque one /mcp
     cannot read. */
  if (which === 'authorize' && !target.searchParams.has('resource')) target.searchParams.set('resource', netbyResourceUrl().href)
  const init: RequestInit & { duplex?: 'half' } = { method: request.method, headers: request.headers, redirect: 'manual' }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = await request.arrayBuffer()
  }
  const res = await auth().handler(new Request(target, init))
  if ((which === 'token' || which === 'revoke') && res.status >= 400) await logRefusal(which, init.body, res)
  const location = res.headers.get('location')
  if (!location || !location.startsWith('/')) return res
  const headers = new Headers(res.headers)
  headers.set('location', `${authBaseUrl()}${location}`)
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

/* A refused token or revoke request, in the logs: what the provider said
   and who asked, so a failing agent can be told apart (ChatGPT signs its
   requests, Claude does not). Never a code, a token or the assertion
   itself: only its audience, which says which address the agent signed
   for. */
async function logRefusal(which: Which, body: RequestInit['body'], res: Response) {
  try {
    const form = body instanceof ArrayBuffer ? new URLSearchParams(new TextDecoder().decode(body)) : new URLSearchParams()
    const answer = (await res.clone().json().catch(() => ({}))) as { error?: unknown; error_description?: unknown }
    const assertion = form.get('client_assertion')
    let assertionAud: unknown
    if (assertion) {
      try {
        assertionAud = decodeJwt(assertion).aud
      } catch {
        assertionAud = 'unreadable'
      }
    }
    console.warn(
      `netby auth: ${which} refused ${JSON.stringify({ status: res.status, error: answer.error, description: answer.error_description, grant: form.get('grant_type'), client: form.get('client_id'), assertionAud })}`,
    )
    /* invalid_grant is mostly an old or used code or refresh token, which
       the agent recovers from by signing in again: hourly, not at once. */
    const error = typeof answer.error === 'string' ? answer.error : null
    alert(
      `${which} request refused`,
      { status: res.status, error, grant: form.get('grant_type'), client: form.get('client_id'), assertionAud: typeof assertionAud === 'string' ? assertionAud : Array.isArray(assertionAud) ? assertionAud.join(' ') : null },
      error === 'invalid_grant' ? 'notice' : 'error',
    )
  } catch {
    console.warn(`netby auth: ${which} refused ${JSON.stringify({ status: res.status })}`)
    alert(`${which} request refused`, { status: res.status })
  }
}
