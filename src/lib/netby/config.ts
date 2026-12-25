/* Where the MCP server lives and who issues its tokens. docs/netby.md.

   The resource URL is what a person pastes into ChatGPT, what the
   Protected Resource Metadata names as `resource`, and the audience Netby's
   authorization server writes into the tokens it issues: the three must be the same
   string, so it comes from configuration and never from the request's own
   Host header. */

export const MCP_PATH = '/mcp'

export function netbyResourceUrl(): URL {
  return new URL(process.env.MCP_URL ?? 'https://netby.ai/mcp')
}

/* Refresh tokens only: the person's id is the token's subject, and nothing
   else of their account is read. */
export const NETBY_SCOPES = ['offline_access'] as const

/* Netby's own authorization server (src/lib/auth/): the issuer named in
   the Protected Resource Metadata. */
export { authIssuer } from '#/lib/auth/config'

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
