import { createHash } from 'node:crypto'
import { createClerkClient } from '@clerk/backend'
import { OAuthError, OAuthErrorCode, type AuthInfo, type OAuthTokenVerifier } from '@modelcontextprotocol/server'
import { createLocalJWKSet, decodeProtectedHeader, errors as joseErrors, jwtVerify, type JSONWebKeySet } from 'jose'
import { auth } from '#/lib/auth/server'
import { noteApp } from './apps'
import { authIssuer, netbyResourceUrl } from './config'

/* Who is calling /mcp: a Netby account, from an OAuth access token whose
   audience is this server. No organisation, no payment.

   The tokens are JWTs that Netby's own authorization server signed
   (src/lib/auth/), checked here with its public keys, without a request.
   While accounts move off Clerk, a token Clerk issued is still taken, by
   asking Clerk, as long as CLERK_SECRET_KEY is set: an agent connected
   before the move keeps working until its Clerk token runs out, and then
   connects again. Removing the key ends that. */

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
   clients only, once its issuer has verified that it issued it to that
   client; a token that names another audience is still refused. Netby's
   own server gives every token the audience /mcp, even when no resource
   was asked for (src/lib/auth/issuer.ts). */
const NO_AUDIENCE_CLIENT = /^https:\/\/chatgpt\.com\/oauth\/(?:[A-Za-z0-9_-]{1,64}\/)?client\.json$/

/* Whether a token is for this server: its audience is ours, or it has
   none and comes from one of ChatGPT's clients. */
export function netbyTokenFor(aud: Array<string> | undefined, clientId: string | undefined, ours = netbyResourceUrl().href): boolean {
  if (netbyAudience(aud, ours)) return true
  return (aud ?? []).length === 0 && !!clientId && NO_AUDIENCE_CLIENT.test(clientId)
}

const TRUST_MS = 60_000
const verified = new Map<string, { info: AuthInfo; until: number }>()

const refused = () => new OAuthError(OAuthErrorCode.InvalidToken, 'The access token is not valid for this server')

/* The authorization server's public keys, read in-process (no request)
   and kept five minutes; a key the copy does not have is read again once. */
let keys: { set: ReturnType<typeof createLocalJWKSet>; kids: Set<string>; until: number } | null = null
async function publicKeys(kid: string | undefined) {
  if (!keys || keys.until < Date.now() || (kid && !keys.kids.has(kid))) {
    const jwks = (await auth().api.getJwks()) as JSONWebKeySet
    keys = { set: createLocalJWKSet(jwks), kids: new Set(jwks.keys.map((k) => k.kid).filter((k): k is string => !!k)), until: Date.now() + 5 * 60_000 }
  }
  return keys
}

async function accepted(token: string, t: { subject: string; clientId: string; scopes: Array<string>; expiration?: number }, by: string): Promise<AuthInfo> {
  /* Once per token a minute: who connected, with which client. */
  console.log('netby auth: accepted', JSON.stringify({ by, client: t.clientId, scopes: t.scopes }))
  /* Which apps the person uses, for My agents (apps.ts). */
  await noteApp(t.subject, t.clientId)
  return {
    token,
    clientId: t.clientId,
    scopes: t.scopes,
    expiresAt: t.expiration ?? Math.floor((Date.now() + TRUST_MS) / 1000),
    resource: netbyResourceUrl(),
    extra: { principal: { userId: t.subject, clientId: t.clientId } satisfies NetbyPrincipal },
  }
}

/* A token of Netby's own server, or null when it is not one (no key of
   ours signed it), so the caller can try Clerk's. */
async function verifyOwn(token: string): Promise<AuthInfo | null> {
  let kid: string | undefined
  try {
    kid = decodeProtectedHeader(token).kid
  } catch {
    return null
  }
  const k = await publicKeys(kid)
  if (kid && !k.kids.has(kid)) return null
  let payload
  try {
    ;({ payload } = await jwtVerify(token, k.set, { issuer: authIssuer() }))
  } catch (e) {
    if (e instanceof joseErrors.JWKSNoMatchingKey) return null
    console.warn('netby auth: refused (own)', JSON.stringify({ reason: (e as Error).name }))
    throw refused()
  }
  const aud = typeof payload.aud === 'string' ? [payload.aud] : payload.aud
  const clientId = String(payload.client_id ?? payload.azp ?? '')
  if (!payload.sub || !clientId || !netbyTokenFor(aud, clientId)) {
    console.warn('netby auth: refused', JSON.stringify({ client: clientId, aud: aud ?? null, expected: netbyResourceUrl().href }))
    throw refused()
  }
  const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ').filter(Boolean) : []
  return accepted(token, { subject: payload.sub, clientId, scopes, expiration: payload.exp }, 'netby')
}

/* A token Clerk issued before the move, while CLERK_SECRET_KEY is set. */
async function verifyWithClerk(token: string): Promise<AuthInfo> {
  const secretKey = process.env.CLERK_SECRET_KEY
  if (!secretKey) throw refused()
  let t
  try {
    t = await createClerkClient({ secretKey }).idPOAuthAccessToken.verify(token)
  } catch (e) {
    const status = (e as { status?: number }).status
    console.warn('netby auth: refused (clerk)', JSON.stringify({ status }))
    if (status && status >= 500) throw new OAuthError(OAuthErrorCode.ServerError, 'Clerk did not answer')
    throw refused()
  }
  if (t.revoked || t.expired || !netbyTokenFor(t.aud, t.clientId)) {
    console.warn('netby auth: refused', JSON.stringify({ client: t.clientId, revoked: t.revoked, expired: t.expired, aud: t.aud ?? null, expected: netbyResourceUrl().href }))
    throw refused()
  }
  return accepted(token, { subject: t.subject, clientId: t.clientId, scopes: t.scopes ?? [], expiration: t.expiration ?? undefined }, 'clerk')
}

async function verifyToken(token: string): Promise<AuthInfo> {
  return (await verifyOwn(token)) ?? verifyWithClerk(token)
}

export const netbyVerifier: OAuthTokenVerifier = {
  async verifyAccessToken(token) {
    const key = createHash('sha256').update(token).digest('hex')
    const hit = verified.get(key)
    if (hit && hit.until > Date.now()) return hit.info
    const info = await verifyToken(token)
    if (verified.size > 1000) verified.clear()
    verified.set(key, { info, until: Math.min(Date.now() + TRUST_MS, (info.expiresAt ?? Infinity) * 1000) })
    return info
  },
}
