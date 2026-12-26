/* Where Netby's own sign-in lives. Plain values, safe for any module.
   docs/netby.md, «Sign-in».

   Netby is its own OAuth authorization server since it left Clerk
   (December 2026). The issuer stays https://clerk.netby.ai, the address
   Clerk used under Netby's own domain: ChatGPT's plugin package names its
   authorize and token addresses (docs/submission.md), and keeping them
   means no listing has to be submitted again. The name is only a name now:
   the host is served by this app. Changing it to auth.netby.ai later is a
   change of AUTH_ISSUER plus one new plugin upload to OpenAI. */

export function authIssuer(): string {
  return (process.env.AUTH_ISSUER ?? 'https://clerk.netby.ai').replace(/\/+$/, '')
}

/* The site people sign in on: Better Auth's own routes (/api/auth/...),
   the sign-in page and the consent page live here. */
export function authBaseUrl(): string {
  return (process.env.AUTH_BASE_URL ?? process.env.SITE_URL ?? 'https://netby.ai').replace(/\/+$/, '')
}

export const AUTH_BASE_PATH = '/api/auth'

/* The issuer's public addresses, the ones Clerk had: what clients are told
   in the authorization server metadata and what ChatGPT's plugin package
   names. Each is answered by Better Auth's own endpoint (oauth-alias.ts). */
export const ISSUER_PATHS = {
  authorize: '/oauth/authorize',
  token: '/oauth/token',
  revoke: '/oauth/token/revoke',
  jwks: '/.well-known/jwks.json',
} as const

/* Better Auth's endpoints behind them, under AUTH_BASE_PATH. */
export const PROVIDER_PATHS = {
  authorize: '/oauth2/authorize',
  token: '/oauth2/token',
  revoke: '/oauth2/revoke',
  jwks: '/jwks',
} as const

/* What a person's own account id looks like: Clerk's form, so the ids
   carried over from Clerk and new ones read the same. */
export const USER_ID_PREFIX = 'user_'

/* The domain the sign-in cookie is shared on: AUTH_COOKIE_DOMAIN, or, when
   the issuer's host is under the site's (clerk.netby.ai under netby.ai),
   the site's host. None when they are the same host (locally). */
export function cookieDomain(): string | null {
  if (process.env.AUTH_COOKIE_DOMAIN) return process.env.AUTH_COOKIE_DOMAIN
  const site = new URL(authBaseUrl()).hostname
  const issuer = new URL(authIssuer()).hostname
  return issuer !== site && issuer.endsWith(`.${site}`) ? site : null
}
