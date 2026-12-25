/* Carries Netby's accounts over from Clerk into its own tables
   (src/lib/auth/import.ts, docs/netby.md «Sign-in», «Leaving Clerk»).

   Each account keeps its Clerk id (user_...), which every Netby table
   uses, so groups, messages, Telegram links and My agents stay as they
   are. Its Google account is linked by Google's own id, and a password,
   where it had one, keeps working: Clerk's bcrypt digest is copied as it
   is. Running it again changes nothing for an account already carried.

   Where the data comes from:
   - Clerk's Backend API, with CLERK_SECRET_KEY: ids, addresses, names,
     Google ids, and the staff flag of private metadata.
   - Password digests come only in the CSV that Clerk's dashboard exports
     (Settings → Export users); pass it with --csv. Without it, accounts
     that had a password are listed, and sign in with Google or a code.
   - --from-json reads a saved copy of the API's user list instead of the
     API (for a test, or a run without the key).

   Nothing is written without --write. The output names ids and counts,
   never an address or a digest.

   DATABASE_URL=… CLERK_SECRET_KEY=… npx tsx scripts/import-clerk-users.ts --csv users.csv [--write] */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { csv: { type: 'string' }, 'from-json': { type: 'string' }, write: { type: 'boolean', default: false } } })

type ClerkUser = {
  id: string
  firstName: string | null
  lastName: string | null
  createdAt: number
  passwordEnabled: boolean
  primaryEmailAddressId: string | null
  emailAddresses: Array<{ id: string; emailAddress: string; verification: { status: string } | null }>
  externalAccounts: Array<{ provider: string; providerUserId: string }>
  privateMetadata: Record<string, unknown>
}

/* The API's user list, every page. */
async function clerkUsers(): Promise<Array<ClerkUser>> {
  if (values['from-json']) {
    const raw = JSON.parse(readFileSync(values['from-json'], 'utf8')) as { data?: Array<ClerkUser> } | Array<ClerkUser>
    return Array.isArray(raw) ? raw : (raw.data ?? [])
  }
  const secretKey = process.env.CLERK_SECRET_KEY
  if (!secretKey) throw new Error('CLERK_SECRET_KEY is not set (or pass --from-json)')
  const { createClerkClient } = await import('@clerk/backend')
  const clerk = createClerkClient({ secretKey })
  const all: Array<ClerkUser> = []
  for (let offset = 0; ; offset += 100) {
    const { data } = await clerk.users.getUserList({ limit: 100, offset, orderBy: '+created_at' })
    all.push(...(data as unknown as Array<ClerkUser>))
    if (data.length < 100) break
  }
  return all
}

/* A minimal CSV reader: quoted fields, doubled quotes, commas and line
   breaks inside quotes. */
export function parseCsv(text: string): Array<Record<string, string>> {
  const rows: Array<Array<string>> = []
  let row: Array<string> = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += ch
  }
  if (field || row.length) {
    row.push(field)
    rows.push(row)
  }
  const [header, ...rest] = rows
  if (!header) return []
  return rest.filter((r) => r.some(Boolean)).map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), r[i] ?? ''])))
}

/* Clerk id → bcrypt digest, from the dashboard's CSV. */
function digests(): Map<string, string> {
  const out = new Map<string, string>()
  if (!values.csv) return out
  for (const r of parseCsv(readFileSync(values.csv, 'utf8'))) {
    const hasher = (r.password_hasher ?? 'bcrypt').toLowerCase()
    if (r.id && r.password_digest && hasher === 'bcrypt') out.set(r.id, r.password_digest)
  }
  return out
}

const users = await clerkUsers()
const passwords = digests()
const { importAccount } = await import('../src/lib/auth/import')

let created = 0
let kept = 0
const taken: Array<string> = []
const noDigest: Array<string> = []
const noEmail: Array<string> = []
for (const u of users) {
  const primary = u.emailAddresses.find((e) => e.id === u.primaryEmailAddressId) ?? u.emailAddresses[0]
  if (!primary) {
    noEmail.push(u.id)
    continue
  }
  const google = u.externalAccounts.find((a) => a.provider === 'oauth_google' || a.provider === 'google')
  const digest = passwords.get(u.id) ?? null
  if (u.passwordEnabled && !digest) noDigest.push(u.id)
  const account = {
    id: u.id,
    email: primary.emailAddress,
    name: [u.firstName, u.lastName].filter(Boolean).join(' ') || primary.emailAddress.split('@')[0]!,
    emailVerified: primary.verification?.status === 'verified',
    googleId: google?.providerUserId ?? null,
    passwordDigest: digest,
    staff: u.privateMetadata?.staff === true,
    createdAt: new Date(u.createdAt),
  }
  const what = `${u.id}${account.googleId ? ' google' : ''}${digest ? ' password' : ''}${account.staff ? ' staff' : ''}`
  if (!values.write) {
    console.log(`would carry ${what}`)
    continue
  }
  const r = await importAccount(account)
  if (r === 'address taken') {
    taken.push(u.id)
    console.log(`NOT carried ${what}: its address already has another account here`)
    continue
  }
  if (r === 'created') created++
  else kept++
  console.log(`${r === 'created' ? 'carried' : 'already there'} ${what}`)
}

console.log(`\n${users.length} accounts in Clerk${values.write ? `: ${created} carried, ${kept} already there` : ' (nothing written: pass --write)'}`)
if (noDigest.length) console.log(`had a password but no digest in the CSV (sign in with Google or a code): ${noDigest.join(', ')}`)
if (taken.length) console.log(`address already used by an account made here (someone signed in before the import; fix by hand): ${taken.join(', ')}`)
if (noEmail.length) console.log(`no email address, left out: ${noEmail.join(', ')}`)
process.exit(0)
