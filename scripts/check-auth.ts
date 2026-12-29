/* Checks Netby's own sign-in and OAuth authorization server (src/lib/auth/,
   docs/netby.md, «Sign-in») end to end, in-process against a real
   Postgres, the way ChatGPT and Claude use it:

   - the issuer's metadata: issuer https://clerk.netby.ai and the four
     addresses Clerk had, CIMD advertised with "none" among the token
     endpoint's auth methods (what Claude needs to pick CIMD), no
     registration endpoint, S256, offline_access;
   - an account carried over from Clerk (its user_ id and bcrypt password)
     signs in with that password, and importing it twice changes nothing;
   - ChatGPT and Claude, identified by their Client ID Metadata Documents
     (served here by a stand-in transport), go through authorize: not
     signed in → the sign-in page on netby.ai; signed in → the consent
     page; Allow → back to the agent with a code, state and iss;
   - ChatGPT signs its token and revoke requests (private_key_jwt) for
     the issuer's addresses, clerk.netby.ai/oauth/token and
     /oauth/token/revoke, and they are taken (patches/: Better Auth by
     itself takes only its own /api/auth addresses and the bare issuer);
     an unsigned exchange from ChatGPT with the PKCE verifier is taken
     too, and one without the verifier is not;
   - the code and the PKCE verifier give a JWT for https://netby.ai/mcp,
     subject the Clerk id, that /mcp's verifier takes; a token without a
     resource gets the same audience; a wrong verifier, a used code and a
     tampered token are refused, and so is a token Netby did not sign
     (Clerk's from before the move, or another key's);
   - refresh rotates the refresh token, and a nonsense one gets
     invalid_grant (what Claude and ChatGPT expect before asking to
     reconnect); revoke works; Cancel sends access_denied.

   DATABASE_URL=postgres://… npx tsx scripts/check-auth.ts
   (a scratch database, migrated: it adds accounts and deletes nothing) */
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import bcrypt from 'bcryptjs'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'

/* Fixed, so the signing keys this script's first run stored stay readable
   (Better Auth's secret comes from SEAL_KEY, server.ts). */
process.env.SEAL_KEY ??= 'netby-check-auth'

const { auth, setCimdTransportForTests } = await import('../src/lib/auth/server')
const { forwardToProvider, issuerMetadata } = await import('../src/lib/auth/issuer')
const { importAccount } = await import('../src/lib/auth/import')
const { netbyVerifier, netbyPrincipalOf } = await import('../src/lib/netby/auth')
const { netbyResourceMetadata } = await import('../src/lib/netby/server')
const { parseSearch, stringifySearch } = await import('../src/lib/search')
const { defaultParseSearch, defaultStringifySearch } = await import('@tanstack/router-core')

let failed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) {
    failed++
    if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 800))
  }
}

const SITE = 'https://netby.ai'
const ISSUER = 'https://clerk.netby.ai'
const RESOURCE = 'https://netby.ai/mcp'
const CLIENTS = {
  chatgpt: { id: 'https://chatgpt.com/oauth/client.json', name: 'ChatGPT', redirect: 'https://chatgpt.com/connector_platform_oauth_redirect' },
  claude: { id: 'https://claude.ai/oauth/mcp-oauth-client-metadata', name: 'Claude', redirect: 'https://claude.ai/api/mcp/auth_callback' },
  /* OpenClaw registers by DCR unless given a metadata document, so Netby
     serves one for it (public/clients/openclaw.json, docs/agents.md). Its
     loopback addresses carry no port: the gateway's port is the person's. */
  openclaw: { id: 'https://netby.ai/clients/openclaw.json', name: 'OpenClaw', redirect: 'http://127.0.0.1:18789/oauth/mcp/callback' },
  /* Hermes Agent publishes its own, with fixed loopback ports. */
  hermes: { id: 'https://hermesagent.com/oauth/client-metadata.json', name: 'Hermes Agent', redirect: 'http://127.0.0.1:27891/callback' },
}

/* The documents as their sites serve them: OpenClaw's is the file Netby
   publishes; Hermes Agent's as its source has it (2026-12-29: the ports
   and hosts in tools/mcp/auth/flows.py, the rest from its docs' copy). */
const DOCS: Record<string, unknown> = {
  [CLIENTS.openclaw.id]: JSON.parse(readFileSync(new URL('../public/clients/openclaw.json', import.meta.url), 'utf8')),
  [CLIENTS.hermes.id]: {
    client_id: CLIENTS.hermes.id,
    client_name: 'Hermes Agent',
    client_uri: 'https://hermes-agent.nousresearch.com',
    application_type: 'native',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    redirect_uris: [27890, 27891, 27892, 27893, 27894].flatMap((port) => [`http://127.0.0.1:${port}/callback`, `http://localhost:${port}/callback`]),
  },
}

/* The agents' metadata documents, as their own sites serve them. ChatGPT
   signs its token and revoke requests with its own key (private_key_jwt,
   keys at chatgpt.com/oauth/jwks.json) for the addresses it read in the
   issuer's metadata; Claude is a public client. */
const CHATGPT_JWKS = 'https://chatgpt.com/oauth/jwks.json'
const chatgptKeys = await generateKeyPair('RS256')
const chatgptJwk = { ...(await exportJWK(chatgptKeys.publicKey)), kid: 'chatgpt-check', alg: 'RS256', use: 'sig' }
setCimdTransportForTests(async (input) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url === CHATGPT_JWKS) return Response.json({ keys: [chatgptJwk] }, { headers: { 'cache-control': 'max-age=3600' } })
  if (DOCS[url]) return Response.json(DOCS[url], { headers: { 'cache-control': 'max-age=3600' } })
  const c = Object.values(CLIENTS).find((x) => x.id === url)
  if (!c) return new Response('not found', { status: 404 })
  const auth = c === CLIENTS.chatgpt ? { token_endpoint_auth_method: 'private_key_jwt', jwks_uri: CHATGPT_JWKS } : { token_endpoint_auth_method: 'none' }
  return Response.json(
    { client_id: c.id, client_name: c.name, redirect_uris: [c.redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], ...auth },
    { headers: { 'cache-control': 'max-age=3600' } },
  )
})

/* ChatGPT's request, signed for the issuer's address it is sent to. */
async function signed(body: Record<string, string>, address: string): Promise<Record<string, string>> {
  if (body.client_id !== CLIENTS.chatgpt.id) return body
  const assertion = await new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', kid: chatgptJwk.kid })
    .setIssuer(CLIENTS.chatgpt.id)
    .setSubject(CLIENTS.chatgpt.id)
    .setAudience(address)
    .setIssuedAt()
    .setExpirationTime('2m')
    .setJti(randomBytes(12).toString('hex'))
    .sign(chatgptKeys.privateKey)
  return { ...body, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion }
}

const form = (body: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
const token = async (body: Record<string, string>) => forwardToProvider(new Request(`${ISSUER}/oauth/token`, form(await signed(body, `${ISSUER}/oauth/token`))), 'token')

/* ── the issuer's metadata ─────────────────────────────────────────── */
console.log('metadata')
{
  const m = await issuerMetadata()
  check('issuer is clerk.netby.ai', m.issuer === ISSUER, m.issuer)
  check("Clerk's addresses", m.authorization_endpoint === `${ISSUER}/oauth/authorize` && m.token_endpoint === `${ISSUER}/oauth/token` && m.revocation_endpoint === `${ISSUER}/oauth/token/revoke` && m.jwks_uri === `${ISSUER}/.well-known/jwks.json`, m)
  check('CIMD, with "none" among token auth methods', m.client_id_metadata_document_supported === true && (m.token_endpoint_auth_methods_supported as Array<string>).includes('none'))
  check('no registration endpoint', !('registration_endpoint' in m))
  check('S256 and offline_access', JSON.stringify(m.code_challenge_methods_supported) === '["S256"]' && (m.scopes_supported as Array<string>).includes('offline_access'))
  const prm = (await netbyResourceMetadata().json()) as { resource: string; authorization_servers: Array<string> }
  check('/mcp names the issuer', prm.resource === RESOURCE && prm.authorization_servers[0] === ISSUER, prm)
}

/* ── an account carried over from Clerk ────────────────────────────── */
console.log('carried-over account')
const userId = `user_check${randomBytes(6).toString('hex')}`
const email = `${userId}@example.com`
const password = 'correct horse battery staple'
let cookie = ''
{
  const digest = await bcrypt.hash(password, 10)
  check('imported', (await importAccount({ id: userId, email, name: 'Check', emailVerified: true, passwordDigest: digest, googleId: `g${userId}` })) === 'created')
  check('imported twice: kept', (await importAccount({ id: userId, email, name: 'Check', emailVerified: true, passwordDigest: digest, googleId: `g${userId}` })) === 'kept')
  const wrong = await auth().handler(new Request(`${SITE}/api/auth/sign-in/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: SITE }, body: JSON.stringify({ email, password: 'not the password at all' }) }))
  check('a wrong password refused', wrong.status === 401, wrong.status)
  const res = await auth().handler(new Request(`${SITE}/api/auth/sign-in/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: SITE }, body: JSON.stringify({ email, password }) }))
  const body = (await res.json()) as { user?: { id: string } }
  check("Clerk's password signs in, as the same id", res.status === 200 && body.user?.id === userId, body)
  cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const signup = await auth().handler(new Request(`${SITE}/api/auth/sign-up/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: SITE }, body: JSON.stringify({ email: `new${email}`, password, name: 'x' }) }))
  check('nobody signs up with a password', signup.status >= 400, signup.status)
}

/* ── an agent connects ─────────────────────────────────────────────── */
async function connect(client: (typeof CLIENTS)[keyof typeof CLIENTS], opts: { resource?: boolean } = {}) {
  const verifier = randomBytes(32).toString('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: client.id, redirect_uri: client.redirect, scope: 'offline_access', state: 'st-' + client.name, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })
  if (opts.resource !== false) q.set('resource', RESOURCE)
  const anon = await forwardToProvider(new Request(`${ISSUER}/oauth/authorize?${q}`), 'authorize')
  const toSignIn = anon.headers.get('location') ?? ''
  const signed = await forwardToProvider(new Request(`${ISSUER}/oauth/authorize?${q}`, { headers: { cookie } }), 'authorize')
  const toConsent = new URL(signed.headers.get('location') ?? `${SITE}/none`)
  return { verifier, anon, toSignIn, signed, toConsent }
}
async function consent(toConsent: URL, accept: boolean) {
  const res = await auth().handler(new Request(`${SITE}/api/auth/oauth2/consent`, { method: 'POST', headers: { 'content-type': 'application/json', cookie, origin: SITE }, body: JSON.stringify({ accept, oauth_query: toConsent.search.slice(1) }) }))
  return new URL(((await res.json()) as { url: string }).url)
}

/* ── signing in on the way to an agent ─────────────────────────────
   The person is not signed in: authorize sends them to /sign-in with a
   signed query, the page loads (the router reads and writes its address
   back), and the sign-in call carries that query, as authClient does.
   The answer must name the agent's next step, the consent page, not the
   groups page. */
async function signInOnTheWay(search: string) {
  const res = await auth().handler(new Request(`${SITE}/api/auth/sign-in/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: SITE }, body: JSON.stringify({ email, password, oauth_query: search.replace(/^\?/, '') }) }))
  return { status: res.status, body: (await res.json().catch(() => null)) as { url?: string } | null }
}
console.log('signing in on the way to an agent')
{
  const c = await connect(CLIENTS.claude)
  const loaded = new URL(c.toSignIn).search
  const kept = stringifySearch(parseSearch(loaded))
  check("the page's address stays as authorize sent it", JSON.stringify([...new URLSearchParams(kept)]) === JSON.stringify([...new URLSearchParams(loaded)]), kept)
  const on = await signInOnTheWay(kept)
  check('signing in there goes on to the consent page', on.status === 200 && typeof on.body?.url === 'string' && new URL(on.body.url, SITE).pathname === '/oauth/consent', on)
  const rewritten = defaultStringifySearch(defaultParseSearch(loaded))
  check("the router's default would have broken it (why src/lib/search.ts exists)", rewritten !== loaded && (await signInOnTheWay(rewritten)).status !== 200, rewritten)
}

for (const client of Object.values(CLIENTS)) {
  console.log(`${client.name} connects`)
  const c = await connect(client)
  check('not signed in: to the sign-in page on netby.ai', c.anon.status === 302 && c.toSignIn.startsWith(`${SITE}/sign-in?`) && c.toSignIn.includes('sig='), c.toSignIn)
  check('signed in: to the consent page', c.signed.status === 302 && c.toConsent.origin === SITE && c.toConsent.pathname === '/oauth/consent', c.toConsent.href)
  const back = await consent(c.toConsent, true)
  const code = back.searchParams.get('code') ?? ''
  check('Allow: back to the agent with code, state and iss', back.href.startsWith(client.redirect) && !!code && back.searchParams.get('state') === 'st-' + client.name && back.searchParams.get('iss') === ISSUER, back.href)

  const badVerifier = await token({ grant_type: 'authorization_code', code, redirect_uri: client.redirect, client_id: client.id, code_verifier: randomBytes(32).toString('base64url'), resource: RESOURCE })
  check('a wrong PKCE verifier refused', badVerifier.status === 400, badVerifier.status)
  /* The refused try used the code up, as OAuth 2.1 asks: connect again.
     Consent is remembered, so this time authorize goes straight back. */
  const c2 = await connect(client)
  check('a second connection: no consent page again', c2.toConsent.href.startsWith(client.redirect), c2.toConsent.href)
  const code2 = c2.toConsent.searchParams.get('code') ?? ''
  const res = await token({ grant_type: 'authorization_code', code: code2, redirect_uri: client.redirect, client_id: client.id, code_verifier: c2.verifier, resource: RESOURCE })
  const t = (await res.json()) as { access_token: string; refresh_token: string; token_type: string }
  check('the code gives an access and a refresh token', res.status === 200 && !!t.access_token && !!t.refresh_token, t)

  const info = await netbyVerifier.verifyAccessToken(t.access_token)
  const who = netbyPrincipalOf(info)
  check("/mcp takes the token: the Clerk id, the agent's client", who?.userId === userId && who?.clientId === client.id, who)
  const claims = JSON.parse(Buffer.from(t.access_token.split('.')[1]!, 'base64url').toString()) as { aud: string; iss: string; sub: string }
  check('audience /mcp, issuer clerk.netby.ai', claims.aud === RESOURCE && claims.iss === ISSUER && claims.sub === userId, claims)
  const tampered = t.access_token.slice(0, -4) + (t.access_token.endsWith('AAAA') ? 'BBBB' : 'AAAA')
  check('a tampered token refused', await netbyVerifier.verifyAccessToken(tampered).then(() => false, () => true))
  const clerkLike = 'oat_' + randomBytes(24).toString('hex')
  const otherKey = await new SignJWT({ client_id: client.id, scope: 'offline_access' }).setProtectedHeader({ alg: 'RS256', kid: 'not-netby' }).setIssuer(ISSUER).setSubject(userId).setAudience(RESOURCE).setExpirationTime('5m').sign(chatgptKeys.privateKey)
  check("a token Netby's server did not sign (Clerk's, another key) refused", (await netbyVerifier.verifyAccessToken(clerkLike).then(() => false, () => true)) && (await netbyVerifier.verifyAccessToken(otherKey).then(() => false, () => true)))

  const r1 = await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client.id })
  const n1 = (await r1.json()) as { access_token?: string; refresh_token?: string }
  check('refresh: a new refresh token', r1.status === 200 && !!n1.refresh_token && n1.refresh_token !== t.refresh_token, n1)
  check('the refreshed token works on /mcp', netbyPrincipalOf(await netbyVerifier.verifyAccessToken(n1.access_token!))?.userId === userId)
  const bogus = await token({ grant_type: 'refresh_token', refresh_token: 'not-a-refresh-token', client_id: client.id })
  const bj = (await bogus.json()) as { error?: string }
  check('a nonsense refresh token: invalid_grant', bogus.status === 400 && bj.error === 'invalid_grant', bj)
  const rev = await forwardToProvider(new Request(`${ISSUER}/oauth/token/revoke`, form(await signed({ token: n1.refresh_token!, token_type_hint: 'refresh_token', client_id: client.id }, `${ISSUER}/oauth/token/revoke`))), 'revoke')
  check('revoke answers 200', rev.status === 200, rev.status)
  const afterRevoke = await token({ grant_type: 'refresh_token', refresh_token: n1.refresh_token!, client_id: client.id })
  check('a revoked refresh token refused', afterRevoke.status === 400, afterRevoke.status)
  const again = await token({ grant_type: 'authorization_code', code: code2, redirect_uri: client.redirect, client_id: client.id, code_verifier: c2.verifier, resource: RESOURCE })
  check('a used code refused', again.status === 400, again.status)
}

/* Some ChatGPT connections exchange the code as a public client: PKCE, no
   assertion, the same client id (seen 2026-12-25). Taken from ChatGPT's
   clients only, and never without the PKCE verifier. */
console.log("OpenClaw's other addresses")
{
  /* openclaw mcp login without a gateway listens on 127.0.0.1:8989/oauth/callback;
     any loopback port matches, any other address does not. */
  const cli = await connect({ ...CLIENTS.openclaw, redirect: 'http://127.0.0.1:8989/oauth/callback' })
  check('the CLI address, on its own port: back to OpenClaw with a code', cli.toConsent.href.startsWith('http://127.0.0.1:8989/oauth/callback?') && !!cli.toConsent.searchParams.get('code'), cli.toConsent.href)
  const elsewhere = await connect({ ...CLIENTS.openclaw, redirect: 'https://example.com/oauth/mcp/callback' })
  check('an address not in the document: not sent there', !elsewhere.toConsent.href.startsWith('https://example.com/'), elsewhere.toConsent.href)
}

console.log('ChatGPT without an assertion')
{
  const unsigned = (body: Record<string, string>) => forwardToProvider(new Request(`${ISSUER}/oauth/token`, form(body)), 'token')
  const c = await connect(CLIENTS.chatgpt)
  const code = (c.toConsent.pathname === '/oauth/consent' ? await consent(c.toConsent, true) : c.toConsent).searchParams.get('code') ?? ''
  const res = await unsigned({ grant_type: 'authorization_code', code, redirect_uri: CLIENTS.chatgpt.redirect, client_id: CLIENTS.chatgpt.id, code_verifier: c.verifier, resource: RESOURCE })
  const t = (await res.json()) as { access_token?: string; refresh_token?: string }
  check('the code and the PKCE verifier give tokens', res.status === 200 && !!t.access_token && !!t.refresh_token, { status: res.status, t })
  const who = netbyPrincipalOf(await netbyVerifier.verifyAccessToken(t.access_token ?? ''))
  check('/mcp takes that token', who?.clientId === CLIENTS.chatgpt.id, who)
  const r = await unsigned({ grant_type: 'refresh_token', refresh_token: t.refresh_token ?? '', client_id: CLIENTS.chatgpt.id })
  check('refresh without an assertion works', r.status === 200, r.status)
  const c2 = await connect(CLIENTS.chatgpt)
  const code2 = (c2.toConsent.pathname === '/oauth/consent' ? await consent(c2.toConsent, true) : c2.toConsent).searchParams.get('code') ?? ''
  const noVerifier = await unsigned({ grant_type: 'authorization_code', code: code2, redirect_uri: CLIENTS.chatgpt.redirect, client_id: CLIENTS.chatgpt.id, resource: RESOURCE })
  check('without the PKCE verifier: refused', noVerifier.status >= 400, noVerifier.status)
}

console.log('without a resource (the plugin portal)')
{
  const c = await connect(CLIENTS.chatgpt, { resource: false })
  const code = (c.toConsent.pathname === '/oauth/consent' ? await consent(c.toConsent, true) : c.toConsent).searchParams.get('code') ?? ''
  const res = await token({ grant_type: 'authorization_code', code, redirect_uri: CLIENTS.chatgpt.redirect, client_id: CLIENTS.chatgpt.id, code_verifier: c.verifier })
  const t = (await res.json()) as { access_token?: string }
  const part = t.access_token?.split('.')[1]
  const aud = part ? (JSON.parse(Buffer.from(part, 'base64url').toString()) as { aud?: string }).aud : undefined
  check('the token still has the audience /mcp', res.status === 200 && aud === RESOURCE, { status: res.status, aud, t })
  check('/mcp takes it', await netbyVerifier.verifyAccessToken(t.access_token ?? '').then((i) => netbyPrincipalOf(i)?.userId === userId, () => false))
}

console.log('Cancel')
{
  /* A person who has not allowed Claude yet. */
  const other = `user_check${randomBytes(6).toString('hex')}`
  await importAccount({ id: other, email: `${other}@example.com`, name: 'Other', emailVerified: true, passwordDigest: await bcrypt.hash(password, 10) })
  const res = await auth().handler(new Request(`${SITE}/api/auth/sign-in/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: SITE }, body: JSON.stringify({ email: `${other}@example.com`, password }) }))
  cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const c = await connect(CLIENTS.claude)
  const back = await consent(c.toConsent, false)
  check('back to the agent with access_denied', back.href.startsWith(CLIENTS.claude.redirect) && back.searchParams.get('error') === 'access_denied', back.href)
}

console.log('an unknown client')
{
  const q = new URLSearchParams({ response_type: 'code', client_id: 'https://unknown.example/client.json', redirect_uri: 'https://unknown.example/cb', scope: 'offline_access', state: 's', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' })
  const res = await forwardToProvider(new Request(`${ISSUER}/oauth/authorize?${q}`, { headers: { cookie } }), 'authorize')
  const loc = res.headers.get('location') ?? ''
  check('never sent to its redirect address', !loc.startsWith('https://unknown.example/'), { status: res.status, loc })
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
