/* Where the MCP server lives and who issues its tokens. docs/netby.md.

   The resource URL is what a person pastes into ChatGPT, what the
   Protected Resource Metadata names as `resource`, and the audience Clerk
   writes into the tokens it issues for us: the three must be the same
   string, so it comes from configuration and never from the request's own
   Host header. */

export const MCP_PATH = '/mcp'

export function netbyResourceUrl(): URL {
  return new URL(process.env.MCP_URL ?? 'https://netby.ai/mcp')
}

/* Refresh tokens only: the person's id is the token's subject, and nothing
   else of their Clerk account is read. */
export const NETBY_SCOPES = ['offline_access'] as const

/* Clerk's Frontend API is the authorization server: its issuer is the host
   encoded in the publishable key (pk_live_<base64 of "clerk.example.com$">),
   unless MCP_AUTH_ISSUER names it. */
export function authIssuer(): URL {
  if (process.env.MCP_AUTH_ISSUER) return new URL(process.env.MCP_AUTH_ISSUER)
  const key = process.env.CLERK_PUBLISHABLE_KEY ?? process.env.VITE_CLERK_PUBLISHABLE_KEY
  if (!key) throw new Error('MCP: neither MCP_AUTH_ISSUER nor a Clerk publishable key is set')
  const encoded = key.replace(/^pk_(test|live)_/, '')
  const host = Buffer.from(encoded, 'base64').toString('utf8').replace(/\$$/, '')
  if (!/^[a-z0-9.-]+$/i.test(host)) throw new Error('MCP: the Clerk publishable key does not decode to a host')
  return new URL(`https://${host}`)
}

/* Origins a browser may call /mcp from. ChatGPT's and Claude's servers
   send no Origin at all; a browser-based client (an inspector) does, and
   the spec has the server refuse unknown ones. */
export function allowedOrigins(): Array<string> {
  const extra = (process.env.MCP_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return [netbyResourceUrl().hostname, 'chatgpt.com', 'claude.ai', 'claude.com', 'localhost', '127.0.0.1', '[::1]', ...extra]
}

/* Callback URLs on private addresses are refused (SSRF); a test against a
   receiver on this machine sets this, and production ignores it. */
export const allowPrivateCallbacks = () => process.env.NETBY_WEBHOOK_ALLOW_PRIVATE === '1' && process.env.NODE_ENV !== 'production'

/* The key webhook secrets are sealed with. Generated once by Render;
   changing it makes every stored secret unreadable, and clients must
   subscribe again. */
export function sealKey(): string {
  const key = process.env.SEAL_KEY
  if (!key) throw new Error('SEAL_KEY is not set')
  return `netby:${key}`
}
