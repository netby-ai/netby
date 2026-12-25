import { createHmac, randomBytes } from 'node:crypto'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { emailOTP, jwt } from 'better-auth/plugins'
import { cimd } from '@better-auth/cimd'
import { fetchClientMetadataResource } from '@better-auth/cimd/node'
import { mcp } from '@better-auth/mcp'
import bcrypt from 'bcryptjs'
import { db } from '#/db'
import * as schema from '#/db/schema'
import { netbyResourceUrl } from '#/lib/netby/config'
import { AUTH_BASE_PATH, authBaseUrl, authIssuer, ISSUER_PATHS, USER_ID_PREFIX } from './config'
import { codeMail, sendSignInCode } from './mail'

/* Server only: Netby's own sign-in and OAuth authorization server, Better
   Auth in the app's own database (docs/netby.md, «Sign-in»). Never import
   this from a file a component imports.

   - People sign in on netby.ai with Google, a code sent by email, or a
     password (only the accounts carried over from Clerk that had one, and
     the reviewers' account).
   - Agents (ChatGPT, Claude, VS Code...) get OAuth tokens for /mcp. They
     identify themselves with a Client ID Metadata Document (CIMD): the
     client_id is the URL of their own metadata. No dynamic registration.
   - Access tokens are JWTs signed by this server, audience
     https://netby.ai/mcp, verified locally by auth.ts. */

/* Better Auth's own secret signs its cookies and query parameters. It may
   be set on its own; otherwise it is derived from SEAL_KEY, so a deploy
   needs no new secret. */
function authSecret(): string {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET
  const seal = process.env.SEAL_KEY
  if (!seal) throw new Error('Neither AUTH_SECRET nor SEAL_KEY is set')
  return createHmac('sha256', seal).update('netby:auth-secret').digest('base64url')
}

/* A new account's id in Clerk's form, so ids carried over from Clerk and
   new ones look alike (they are the user_id of every Netby table). */
const newUserId = () => USER_ID_PREFIX + randomBytes(20).toString('base64url').replace(/[-_]/g, '').slice(0, 27)

/* The scopes a client may ask for. Agents ask for offline_access only
   (NETBY_SCOPES): the token's subject is all /mcp needs. */
const SCOPES = ['openid', 'profile', 'email', 'offline_access']

/* Netby's Google Cloud OAuth client: GOOGLE_AUTH_CLIENT_ID and
   GOOGLE_AUTH_CLIENT_SECRET, the names set on Render. */
export const googleClient = () => ({
  clientId: process.env.GOOGLE_AUTH_CLIENT_ID ?? process.env.GOOGLE_CLIENT_ID,
  clientSecret: process.env.GOOGLE_AUTH_CLIENT_SECRET ?? process.env.GOOGLE_CLIENT_SECRET,
})

function google() {
  const { clientId, clientSecret } = googleClient()
  if (!clientId || !clientSecret) return {}
  return { google: { clientId, clientSecret, prompt: 'select_account' as const } }
}

function createAuth() {
  const resource = netbyResourceUrl().href
  return betterAuth({
    appName: 'Netby',
    baseURL: authBaseUrl(),
    basePath: AUTH_BASE_PATH,
    secret: authSecret(),
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: schema.authUsers,
        session: schema.authSessions,
        account: schema.authAccounts,
        verification: schema.authVerifications,
        jwks: schema.authJwks,
        oauthClient: schema.oauthClients,
        oauthAccessToken: schema.oauthAccessTokens,
        oauthRefreshToken: schema.oauthRefreshTokens,
        oauthConsent: schema.oauthConsents,
        oauthResource: schema.oauthResources,
        oauthClientResource: schema.oauthClientResources,
        oauthClientAssertion: schema.oauthClientAssertions,
        rateLimit: schema.authRateLimits,
      },
    }),
    /* The issuer's host (clerk.netby.ai) is answered by this app too, and
       sends people to the sign-in page here. */
    trustedOrigins: [authBaseUrl(), authIssuer()],
    user: {
      additionalFields: {
        /* /admin is for staff only (staff.ts); set by hand in the database.
           Never settable from a request. */
        staff: { type: 'boolean', defaultValue: false, input: false },
      },
    },
    session: {
      /* As Clerk had it: a sign-in lasts a week. */
      expiresIn: 7 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
    },
    emailAndPassword: {
      enabled: true,
      /* Passwords exist only for accounts carried over from Clerk and for
         the reviewers' account: nobody new signs up with one. */
      disableSignUp: true,
      minPasswordLength: 15,
      /* Clerk's digests are bcrypt (carried over, src/lib/auth/import.ts), so
         passwords are bcrypt here too. */
      password: {
        hash: (password) => bcrypt.hash(password, 12),
        verify: ({ hash, password }) => bcrypt.compare(password, hash),
      },
    },
    socialProviders: google(),
    account: {
      accountLinking: { enabled: true, trustedProviders: ['google', 'email-otp'] },
    },
    /* Only what the privacy policy says is kept: of a Google sign-in, the
       Google account's id, not Google's tokens; of the profile, the address
       and the name, not the photo. */
    databaseHooks: {
      account: {
        create: { before: async (a) => ({ data: { ...a, accessToken: null, refreshToken: null, idToken: null } }) },
        update: { before: async (a) => ({ data: { ...a, accessToken: null, refreshToken: null, idToken: null } }) },
      },
      user: {
        create: { before: async (u) => ({ data: { ...u, image: null } }) },
        update: { before: async (u) => ({ data: { ...u, image: null } }) },
      },
    },
    advanced: {
      database: {
        generateId: ({ model }) => (model === 'user' ? newUserId() : randomBytes(16).toString('hex')),
      },
      /* One sign-in for netby.ai and the issuer's host, so an agent's
         authorize request on clerk.netby.ai sees the person signed in on
         netby.ai. */
      crossSubDomainCookies: cookieDomain() ? { enabled: true, domain: cookieDomain()! } : undefined,
      useSecureCookies: authBaseUrl().startsWith('https://'),
      /* The visitor's address, for rate limits: Render's edge puts it in
         True-Client-IP (to check on the first deploy: the log warns when
         none of these is there). */
      ipAddress: { ipAddressHeaders: ['true-client-ip', 'cf-connecting-ip', 'x-forwarded-for'] },
    },
    rateLimit: { enabled: process.env.NODE_ENV === 'production', storage: 'database' },
    plugins: [
      emailOTP({
        sendVerificationOTP: async ({ email, otp }) => {
          /* Awaited, so the page can say when the email did not go
             (codeMail, mail.ts). A code is sent to every address, new ones
             included (signing in with a code makes the account), so how
             long the send takes says nothing about whether the address has
             an account. */
          if (!(await sendSignInCode(email, otp))) {
            const sent = codeMail.getStore()
            if (sent) sent.failed = true
          }
        },
        otpLength: 6,
        expiresIn: 10 * 60,
        allowedAttempts: 5,
        storeOTP: 'hashed',
      }),
      jwt({
        jwt: { issuer: authIssuer() },
        jwks: { keyPairConfig: { alg: 'RS256', modulusLength: 2048 } },
      }),
      mcp({
        resource,
        scopes: SCOPES,
        loginPage: '/sign-in',
        consentPage: '/oauth/consent',
        /* No dynamic registration: clients come by CIMD. */
        allowDynamicClientRegistration: false,
        /* A client that asks for no resource is given /mcp at the
           authorize address (issuer.ts). */
        accessTokenExpiresIn: 60 * 60,
        refreshTokenExpiresIn: 90 * 24 * 60 * 60,
        grantTypes: ['authorization_code', 'refresh_token'],
        advertisedMetadata: { scopes_supported: ['offline_access'] },
        /* ChatGPT signs its token and revoke requests (private_key_jwt)
           for the addresses it read in the issuer's metadata,
           clerk.netby.ai/oauth/token and /oauth/token/revoke (issuer.ts),
           while Better Auth by itself takes only its own addresses under
           /api/auth and the bare issuer. clientAssertionAudiences is
           Netby's patch to the provider (patches/), pinned to its version. */
        clientAssertionAudiences: [`${authIssuer()}${ISSUER_PATHS.token}`, `${authIssuer()}${ISSUER_PATHS.revoke}`],
        /* Some ChatGPT connections (another surface, or dots) exchange the
           code as a public client, with PKCE and no assertion, under the
           same client id that names private_key_jwt. ChatGPT's own clients
           may do that (Netby's patch, patches/); the code still needs its
           PKCE verifier, and anyone else's client still has to sign. */
        allowPublicTokenRequest: (clientId: string) => CHATGPT_CLIENT.test(clientId),
      } as Parameters<typeof mcp>[0] & { clientAssertionAudiences: Array<string>; allowPublicTokenRequest: (clientId: string) => boolean }),
      cimd({
        fetchClientMetadataResource: cimdTransport(),
        metadataProfile: 'mcp-2026-07-28',
      }),
    ],
  })
}

/* ChatGPT's metadata-document clients: the app's own and the ones OpenAI's
   plugin portal registers (https://chatgpt.com/oauth/<id>/client.json). */
const CHATGPT_CLIENT = /^https:\/\/chatgpt\.com\/oauth\/(?:[A-Za-z0-9_-]{1,64}\/)?client\.json$/

/* The domain the sign-in cookie is shared on: AUTH_COOKIE_DOMAIN, or, when
   the issuer's host is under the site's (clerk.netby.ai under netby.ai),
   the site's host. None when they are the same host (locally). */
function cookieDomain(): string | null {
  if (process.env.AUTH_COOKIE_DOMAIN) return process.env.AUTH_COOKIE_DOMAIN
  const site = new URL(authBaseUrl()).hostname
  const issuer = new URL(authIssuer()).hostname
  return issuer !== site && issuer.endsWith(`.${site}`) ? site : null
}

/* The CIMD fetcher, replaceable by a test that has no network
   (scripts/check-auth.ts). Production uses Better Auth's own, which
   resolves once, refuses private addresses and follows no redirect. */
let transportForTests: typeof fetchClientMetadataResource | null = null
export function setCimdTransportForTests(t: typeof fetchClientMetadataResource) {
  if (process.env.NODE_ENV === 'production') throw new Error('not in production')
  transportForTests = t
  instance = null
}
function cimdTransport(): typeof fetchClientMetadataResource {
  return (...args) => (transportForTests ?? fetchClientMetadataResource)(...args)
}

let instance: ReturnType<typeof createAuth> | null = null

/* Built on first use, as the database is (src/db/index.ts). */
export function auth(): ReturnType<typeof createAuth> {
  instance ??= createAuth()
  return instance
}

/* The signed-in person on the site, from the request's cookies. */
export async function sessionUser(headers: Headers): Promise<{ id: string; email: string; name: string; staff: boolean } | null> {
  const s = await auth().api.getSession({ headers })
  if (!s) return null
  const u = s.user as typeof s.user & { staff?: boolean }
  return { id: u.id, email: u.email, name: u.name, staff: u.staff === true }
}
