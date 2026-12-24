import { createHash } from 'node:crypto'
import { clerkClient } from '@clerk/tanstack-react-start/server'
import { OAuthError, OAuthErrorCode, type AuthInfo, type OAuthTokenVerifier } from '@modelcontextprotocol/server'
import { noteApp } from './apps'
import { netbyResourceUrl } from './config'

/* Who is calling /mcp: a Clerk user, from an OAuth access token whose
   audience is this server. No organisation, no payment. */

export interface NetbyPrincipal {
  userId: string
  clientId: string
}

export const netbyPrincipalOf = (auth: AuthInfo | undefined): NetbyPrincipal | null =>
  (auth?.extra?.principal as NetbyPrincipal | undefined) ?? null

/* Whether a token's audience is this server. The log showed ChatGPT's
   tokens carry the resource it asked for (2026-12-14), so only ours is
   taken. */
export function netbyAudience(aud: Array<string> | undefined, ours = netbyResourceUrl().href): boolean {
  const bare = (u: string) => u.replace(/\/+$/, '')
  return !!aud?.some((a) => bare(a) === bare(ours))
}

/* ChatGPT's metadata-document clients: the app's own
   (https://chatgpt.com/oauth/client.json) and the one OpenAI's plugin
   portal registers for a plugin (https://chatgpt.com/oauth/<id>/client.json).
   The portal's client got tokens with no audience (2026-12-18): it was
   given the authorize and token addresses in the plugin's mcp.json
   instead of finding them from /.well-known, and asked for no resource,
   so Clerk set none. A token without an audience is taken from these
   clients only. Clerk has verified that it issued it, in Netby's own
   instance, to that client; a token that names another audience is still
   refused. */
const NO_AUDIENCE_CLIENT = /^https:\/\/chatgpt\.com\/oauth\/(?:[A-Za-z0-9_-]{1,64}\/)?client\.json$/

/* Whether a token is for this server: its audience is ours, or it has
   none and comes from one of ChatGPT's clients. */
export function netbyTokenFor(aud: Array<string> | undefined, clientId: string | undefined, ours = netbyResourceUrl().href): boolean {
  if (netbyAudience(aud, ours)) return true
  return (aud ?? []).length === 0 && !!clientId && NO_AUDIENCE_CLIENT.test(clientId)
}

const TRUST_MS = 60_000
const verified = new Map<string, { info: AuthInfo; until: number }>()

async function verifyWithClerk(token: string): Promise<AuthInfo> {
  const resource = netbyResourceUrl().href
  const client = await clerkClient()
  let t
  try {
    t = await client.idPOAuthAccessToken.verify(token)
  } catch (e) {
    const status = (e as { status?: number }).status
    console.warn('netby auth: refused (clerk)', JSON.stringify({ status }))
    if (status && status >= 500) throw new OAuthError(OAuthErrorCode.ServerError, 'Clerk did not answer')
    throw new OAuthError(OAuthErrorCode.InvalidToken, 'The access token is not valid for this server')
  }
  if (t.revoked || t.expired || !netbyTokenFor(t.aud, t.clientId)) {
    console.warn('netby auth: refused', JSON.stringify({ client: t.clientId, revoked: t.revoked, expired: t.expired, aud: t.aud ?? null, expected: resource }))
    throw new OAuthError(OAuthErrorCode.InvalidToken, 'The access token is not valid for this server')
  }
  /* Once per token a minute: who connected, with which client. */
  console.log('netby auth: accepted', JSON.stringify({ client: t.clientId, aud: t.aud ?? null, scopes: t.scopes ?? [] }))
  /* Which apps the person uses, for My agents (apps.ts). */
  await noteApp(t.subject, t.clientId)
  return {
    token,
    clientId: t.clientId,
    scopes: t.scopes ?? [],
    expiresAt: t.expiration ?? Math.floor((Date.now() + TRUST_MS) / 1000),
    resource: netbyResourceUrl(),
    extra: { principal: { userId: t.subject, clientId: t.clientId } satisfies NetbyPrincipal },
  }
}

export const netbyVerifier: OAuthTokenVerifier = {
  async verifyAccessToken(token) {
    const key = createHash('sha256').update(token).digest('hex')
    const hit = verified.get(key)
    if (hit && hit.until > Date.now()) return hit.info
    const info = await verifyWithClerk(token)
    if (verified.size > 1000) verified.clear()
    verified.set(key, { info, until: Math.min(Date.now() + TRUST_MS, (info.expiresAt ?? Infinity) * 1000) })
    return info
  },
}
