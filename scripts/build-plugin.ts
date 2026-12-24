/* Builds the ZIP uploaded to OpenAI's platform (Plugins → Upload new or
   existing plugin) from plugin/ and plugin-openai/: docs/submission.md.

   npx tsx scripts/build-plugin.ts   → dist/netby-plugin.zip

   Before zipping it checks that the manifest parses, that every file it
   names is there, that its addresses are the ones src/lib/site.ts and the
   pages say, and that nothing secret-looking is in the folder: the ZIP is
   published. assets/icon.svg is the source of the two PNGs and stays out
   of the ZIP.

   Generate the portable files in a temporary directory so the local
   Codex package and the public listing share one source.

   plugin/ is also the Claude plugin submitted to Anthropic's directory
   (docs/submission.md, «Claude»): .claude-plugin/plugin.json and
   README.md are Claude's. They stay out of the ZIP, and this build checks
   that the two manifests agree and that the Claude listing says nothing
   about price either. Anthropic's directory refuses a new plugin with any
   image other than its icon, and the icon too when a file names it
   (automated review, 2026-12-24), so the Codex manifest and the images it
   names live in plugin-openai/: the ZIP is the two folders together, as
   plugin/ alone was before. */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, writeFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { SITE } from '../src/lib/site'

const source = resolve(import.meta.dirname, '..', 'plugin')
const openaiSource = resolve(import.meta.dirname, '..', 'plugin-openai')
const out = resolve(import.meta.dirname, '..', 'dist', 'netby-plugin.zip')
const problems: Array<string> = []

const MANIFEST = '.codex-plugin/plugin.json'
const CLAUDE_MANIFEST = '.claude-plugin/plugin.json'
/* Claude's files in plugin/, left out of the ZIP OpenAI receives. */
const CLAUDE_ONLY = (f: string) => f === '.claude-plugin' || f.startsWith('.claude-plugin/') || f === 'README.md'
for (const name of ['plugin.json', 'mcp.json', '.app.json']) {
  for (const dir of [source, openaiSource]) if (existsSync(join(dir, name))) problems.push('Unexpected public package input: ' + name)
}
/* The Claude plugin holds no image or font but its icon, which the
   directory finds by its place, .claude-plugin/icon.png, and no text in
   it names an image (plugin-openai/ has the Codex ones). */
const IMAGE = /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif|woff2?|ttf|otf)$/i
const claudeFiles: Array<string> = []
const walkClaude = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walkClaude(p)
    else claudeFiles.push(p.slice(source.length + 1))
  }
}
walkClaude(source)
for (const f of claudeFiles) {
  if (f === '.claude-plugin/icon.png') continue
  if (IMAGE.test(f)) problems.push(`plugin/${f} is an image or font: Anthropic's directory refuses it; it belongs in plugin-openai/`)
  else if (/\.(png|jpe?g|gif|webp|svg|ico)\b|assets\//i.test(readFileSync(join(source, f), 'utf8'))) problems.push(`plugin/${f} names an image: Anthropic's directory refuses the plugin for it`)
}
/* The package as OpenAI receives it: plugin/ without Claude's files, with
   plugin-openai/ on top. Every check below reads it. */
const root = mkdtempSync(join(tmpdir(), 'netby-plugin-src-'))
process.on('exit', () => rmSync(root, { recursive: true, force: true }))
cpSync(source, root, { recursive: true, filter: (src) => src === source || !CLAUDE_ONLY(src.slice(source.length + 1)) })
cpSync(openaiSource, root, { recursive: true })
const manifest = JSON.parse(readFileSync(join(root, MANIFEST), 'utf8'))
const ui = manifest.interface ?? {}
const metadataPath = resolve(import.meta.dirname, 'plugin-review.json')
const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'))
const { review, publication } = metadata
const { interface: listing, skills, mcpServers, ...identity } = manifest
if (identity.apps != null || identity.extensions?.['com.openai']?.apps != null) problems.push('Remove private app bindings')
/* The Agent Plugins 1.0.0 files at the root name their schema: a client
   turns MCP off for a plugin whose mcp.json has no $schema. */
const PLUGIN_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
const MCP_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json'
const portable = { $schema: PLUGIN_SCHEMA, ...identity, extensions: { 'com.openai': { interface: listing, review, publication } } }
if (ui.shortDescription?.length > 30) problems.push('Subtitle exceeds 30 characters')
/* OpenAI's review refused the listing for "Free to use." (2026-12-18):
   "Remove pricing, subscription offers, and temporary promotions from the
   description." The words a person reads in the directory, and the
   skill's description, say nothing about price, payment or offers. */
const PRICING = /\b(free|for free|pric(e|es|ed|ing)|paid|pay(ment|ments)?|cost(s)?|charge(s|d)?|subscription(s)?|trial|promo(tion|tions|tional)?|discount(s)?|coupon(s)?|offer(s)?|limited[- ]time|no[- ]cost)\b|[$€£₸]\s?\d/i
const skillDescription = /^description:\s*(.*)$/m.exec(readFileSync(join(root, 'skills', 'netby', 'SKILL.md'), 'utf8'))?.[1] ?? ''
const listingText: Array<[string, string]> = [
  ...Object.entries(ui).flatMap(([k, v]): Array<[string, string]> => (typeof v === 'string' ? [[`interface.${k}`, v]] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x, i) => [`interface.${k}[${i}]`, x]) : [])),
  ...['description'].filter((k) => typeof manifest[k] === 'string').map((k): [string, string] => [k, manifest[k]]),
  ['release_notes', String(publication?.release_notes ?? metadata.release_notes ?? '')],
  ['skills/netby/SKILL.md description', skillDescription],
]
/* The Claude manifest names the same plugin, version and publisher as the
   Codex one, and its listing (description, README) has no price either. */
const claude = JSON.parse(readFileSync(join(source, CLAUDE_MANIFEST), 'utf8'))
for (const k of ['name', 'version'] as const) if (claude[k] !== manifest[k]) problems.push(`${CLAUDE_MANIFEST} ${k} is ${claude[k]}, ${MANIFEST} says ${manifest[k]}`)
for (const k of ['name', 'email', 'url'] as const) if (claude.author?.[k] !== manifest.author?.[k]) problems.push(`${CLAUDE_MANIFEST} author.${k} differs from ${MANIFEST}`)
if (claude.displayName !== ui.displayName) problems.push(`${CLAUDE_MANIFEST} displayName differs from interface.displayName`)
if (claude.privacyPolicyUrl !== `${SITE.url}/privacy`) problems.push(`${CLAUDE_MANIFEST} privacyPolicyUrl must be ${SITE.url}/privacy`)
if (claude.license !== 'AGPL-3.0-only') problems.push(`${CLAUDE_MANIFEST} license must be AGPL-3.0-only, the repository's`)
listingText.push([`${CLAUDE_MANIFEST} description`, String(claude.description ?? '')])
listingText.push(['README.md', readFileSync(join(source, 'README.md'), 'utf8')])
for (const [where, text] of listingText) {
  const hit = PRICING.exec(text)
  if (hit) problems.push(`${where} mentions pricing or an offer ("${hit[0]}"): OpenAI's review refuses it in the listing`)
}
if (ui.defaultPrompt?.length > 3 || (Array.isArray(ui.defaultPrompt) && ui.defaultPrompt.some((p: string) => !p?.trim() || p.length > 128))) problems.push('Invalid default prompts')
for (const [kind, count] of [['positive', 5], ['negative', 3]] as const) {
  const cases = review?.test_cases?.[kind]
  const fields = ['description', 'prompt']
  if (kind === 'positive') fields.push('tools_triggered', 'expected_behavior')
  if (!Array.isArray(cases) || cases.length !== count || cases.some(c => fields.some(k => typeof c?.[k] !== 'string' || !c[k].trim()))) {
    problems.push('Expected ' + count + ' complete ' + kind + ' cases')
  }
}
if (review?.test_credentials != null || review?.reviewer_instructions != null) problems.push('Enter reviewer access in the dashboard')
if (/(sk_(live|test)_|whsec_|-----BEGIN)/.test(JSON.stringify(metadata))) problems.push('Possible key in review metadata')
if (review?.demo_recording_url != null && !/^https:\/\/\S+$/.test(review.demo_recording_url)) problems.push('demo_recording_url must be an https URL')
const want: Record<string, string> = {
  websiteURL: SITE.url,
  privacyPolicyURL: `${SITE.url}/privacy`,
  termsOfServiceURL: `${SITE.url}/terms`,
  supportURL: `${SITE.url}/support`,
}
for (const [k, v] of Object.entries(want)) if (ui[k] !== v) problems.push(`interface.${k} is ${ui[k]}, expected ${v}`)
if (manifest.author?.email !== SITE.supportEmail) problems.push(`author.email is not ${SITE.supportEmail}`)
if (manifest.author?.name !== SITE.operator || ui.developerName !== SITE.operator) problems.push(`author.name and interface.developerName must be ${SITE.operator}`)
const strings = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string')
/* The upload refuses a manifest without these as lists of strings
   (interface.capabilities, 2026-12-17). OpenAI's own plugins use Read,
   Write and Interactive. */
for (const k of ['capabilities', 'defaultPrompt']) if (!strings(ui[k])) problems.push(`interface.${k} must be a list of strings`)
for (const k of ['displayName', 'shortDescription', 'longDescription', 'developerName', 'category', 'brandColor']) if (typeof ui[k] !== 'string' || !ui[k]) problems.push(`interface.${k} must be a string`)
for (const p of [skills, mcpServers, ui.composerIcon, ui.logo]) if (!p || !existsSync(join(root, p))) problems.push(`missing ${p}`)
const mcp = JSON.parse(readFileSync(join(root, mcpServers), 'utf8'))
const servers = Object.values(mcp.mcpServers ?? {}) as Array<{ url?: string; headers?: unknown }>
if (servers.length !== 1) problems.push('exactly one MCP server per plugin')
if (servers[0]?.url !== `${SITE.url}/mcp`) problems.push(`the MCP server is ${servers[0]?.url}, expected ${SITE.url}/mcp`)
if (servers[0]?.headers) problems.push('no headers on the MCP server: it signs in with OAuth')
/* OpenAI's upload refuses a server without extensions.com.openai.auth.type
   (2026-12-18) and reads the sign-in only from there, in the uploaded
   version's mcp.json: the portal has no editor for it, and a draft that
   has been connected keeps its first client. Netby is its own OAuth
   server, ChatGPT registering by CIMD (docs/netby.md); no DCR. Only
   the generated mcp.json carries it: .mcp.json stays as Codex reads it. */
/* The upload then asked for both authorizationUrl and tokenUrl (2026-12-18).
   They are the issuer's (https://clerk.netby.ai, Clerk's old address,
   kept: docs/netby.md «Sign-in»), read here from the live discovery
   documents, as ChatGPT would read them: netby.ai's protected-resource
   metadata names the authorization server, and its RFC 8414 metadata
   names the two endpoints. NETBY_AUTH_METADATA=<file> reads a saved copy
   of that second document instead, for a build without the network. */
async function authServerMetadata(): Promise<{ issuer?: string; authorization_endpoint?: string; token_endpoint?: string }> {
  const saved = process.env.NETBY_AUTH_METADATA
  if (saved) return JSON.parse(readFileSync(saved, 'utf8'))
  const get = async (url: string) => {
    const res = await fetch(url, { headers: { accept: 'application/json' } })
    if (!res.ok) throw new Error(`${url} answered ${res.status}`)
    return res.json() as Promise<any>
  }
  const resource = await get(`${SITE.url}/.well-known/oauth-protected-resource/mcp`)
  const issuer = resource.authorization_servers?.[0]
  if (typeof issuer !== 'string') throw new Error('the protected-resource metadata names no authorization server')
  return get(new URL('/.well-known/oauth-authorization-server', issuer).href)
}
let discovered: Awaited<ReturnType<typeof authServerMetadata>> = {}
try {
  discovered = await authServerMetadata()
} catch (e) {
  problems.push('Could not read the OAuth metadata: ' + (e as Error).message)
}
/* resource: with the two addresses given, the portal's client did not
   read /.well-known and asked for no resource, so its tokens had no
   audience (2026-12-18). Naming it here is for the portal to send it;
   the server takes ChatGPT's audience-less tokens either way
   (src/lib/netby/auth.ts). */
const AUTH: { type: string; client?: { mode: string }; authorizationUrl?: string; tokenUrl?: string; resource?: string } = {
  type: 'oauth',
  client: { mode: 'cimd' },
  authorizationUrl: discovered.authorization_endpoint,
  tokenUrl: discovered.token_endpoint,
  resource: `${SITE.url}/mcp`,
}
if (!['none', 'oauth', 'mixed'].includes(AUTH.type)) problems.push('auth.type must be none, oauth or mixed: the portal cannot connect api_key')
if (AUTH.type !== 'none' && !['cimd', 'dcr', 'provided'].includes(AUTH.client?.mode ?? '')) problems.push('auth.client.mode must be cimd, dcr or provided')
const httpsUrl = (v: unknown) => {
  try {
    const u = new URL(String(v))
    return u.protocol === 'https:' && !u.username && !u.password && !u.hash
  } catch {
    return false
  }
}
if (AUTH.type !== 'none') {
  for (const k of ['authorizationUrl', 'tokenUrl'] as const) if (!httpsUrl(AUTH[k])) problems.push(`auth.${k} must be an https URL, got ${AUTH[k]}`)
  if (AUTH.resource !== servers[0]?.url) problems.push(`auth.resource must be the server's address, ${servers[0]?.url}`)
}

const files: Array<string> = []
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p)
    else if (!p.endsWith('.svg')) files.push(p.slice(root.length + 1))
  }
}
walk(root)
for (const f of files) {
  if (/\.(env|pem|key)$|secret/i.test(f)) problems.push(`${f} looks secret`)
  if (/\.(json|md)$/.test(f) && /(sk_(live|test)_|whsec_|-----BEGIN)/.test(readFileSync(join(root, f), 'utf8'))) problems.push(`${f} holds something that looks like a key`)
}

if (!files.includes(MANIFEST)) problems.push(`no ${MANIFEST}`)
if (!files.some((f) => /^skills\/[^/]+\/SKILL\.md$/.test(f))) problems.push('no skills/<name>/SKILL.md')

if (problems.length) {
  console.error(problems.map((p) => `- ${p}`).join('\n'))
  process.exit(1)
}
mkdirSync(resolve(out, '..'), { recursive: true })
const stage = mkdtempSync(join(tmpdir(), 'netby-plugin-'))
try {
  cpSync(root, stage, { recursive: true })
  const generated = {
    'plugin.json': portable,
    /* The portable spec names the transport streamable-http; .mcp.json,
       for the Codex fallback beside it, keeps "http" as Codex and Claude
       Code spell it. Same server, same URL. */
    'mcp.json': { $schema: MCP_SCHEMA, mcpServers: { netby: { ...servers[0], type: 'streamable-http', extensions: { 'com.openai': { auth: AUTH } } } } },
  }
  for (const [name, value] of Object.entries(generated)) {
    writeFileSync(join(stage, name), JSON.stringify(value, null, 2) + '\n')
  }
  rmSync(out, { force: true })
  execFileSync('zip', ['-r', '-X', '-q', out, '.', '-x', '*.svg'], { cwd: stage })
  const listed = execFileSync('unzip', ['-Z1', out], { encoding: 'utf8' }).trim().split('\n')
  for (const name of [...files, ...Object.keys(generated)]) {
    if (!listed.includes(name)) throw new Error('Missing ZIP entry: ' + name)
  }
  const zipped = JSON.parse(execFileSync('unzip', ['-p', out, 'mcp.json'], { encoding: 'utf8' }))
  for (const [name, server] of Object.entries(zipped.mcpServers ?? {}) as Array<[string, any]>) {
    if (!server?.extensions?.['com.openai']?.auth?.type) throw new Error(`mcp.json: ${name} declares no extensions.com.openai.auth.type`)
    const auth = server.extensions['com.openai'].auth
    if (auth.type !== 'none' && !(httpsUrl(auth.authorizationUrl) && httpsUrl(auth.tokenUrl))) throw new Error(`mcp.json: ${name} needs both authorizationUrl and tokenUrl`)
  }
  execFileSync('unzip', ['-tq', out])
  console.log(out + '\n' + listed.join('\n'))
  if (!review.demo_recording_url) console.warn('Add a video walkthrough URL before submitting for MCP review.')
} finally {
  rmSync(stage, { recursive: true, force: true })
}
