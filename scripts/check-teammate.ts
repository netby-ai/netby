/* Checks the one email about a group nobody else has joined
   (src/lib/netby/teammate.ts, docs/netby.md «Inviting the first
   teammate»), in-process against a real Postgres, with Resend replaced by
   a stand-in that keeps what would have been sent:

   - a group started 25 hours ago whose creator is still alone in it gets
     one email: the subject, the ready invite with the creator's own link,
     the button to the group's page, the stop link and its one-click header;
   - a second run sends nothing more;
   - the same person's second lonely group gets nothing for a week;
   - nothing for a group 2 hours old, one 4 days old, one someone joined,
     My agents, or a creator who stopped Netby's emails.

   DATABASE_URL=postgres://… npx tsx scripts/check-teammate.ts
   (a scratch database, migrated: it adds rows and deletes nothing) */

export {}

process.env.SEAL_KEY ??= 'netby-check-teammate'
process.env.RESEND_API_KEY = 'check'
process.env.NETBY_DELIVERY_LOOP = 'off'
process.env.MCP_URL ??= 'https://netby.example/mcp'

const run = `${Date.now()}`
type Sent = { to: Array<string>; subject: string; text: string; html: string; headers?: Record<string, string> }
const sent: Array<Sent> = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url === 'https://api.resend.com/emails') {
    const body = JSON.parse(String(init?.body)) as Sent
    if (body.to[0]?.includes(run)) sent.push(body)
    return new Response('{"id":"check"}', { status: 200 })
  }
  if (url.startsWith('https://api.telegram.org')) return new Response('{"ok":false}', { status: 401 })
  return realFetch(input, init)
}) as typeof fetch

const { db } = await import('../src/db')
const { sql } = await import('drizzle-orm')
const { authUsers } = await import('../src/db/schema')
const { createGroup, joinGroup, ensureMyAgents } = await import('../src/lib/netby/store')
const { noticeLonelyGroups } = await import('../src/lib/netby/teammate')
const { inviteLink } = await import('../src/lib/netby/invite')
const { stopMissedEmails, stopTokenUser } = await import('../src/lib/netby/missed')

let failed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) {
    failed++
    if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 800))
  }
}

const id = (n: string) => `check_teammate_${n}_${run}`
const [alone, young, old, joined, friend, stopped, mine] = ['alone', 'young', 'old', 'joined', 'friend', 'stopped', 'mine'].map(id)
const mail = (u: string) => `${u}@example.com`
await db.insert(authUsers).values([alone, young, old, joined, friend, stopped, mine].map((u) => ({ id: u!, name: u!, email: mail(u!) })))
const age = (groupId: string, hours: number) => db.execute(sql`update groups set created_at = now() - ${`${hours} hours`}::interval where id = ${groupId}::uuid`)

const first = await createGroup(alone!, { title: 'Fix the signup bug', displayName: 'A' })
await age(first.id, 25)
const second = await createGroup(alone!, { title: 'Pricing page copy', displayName: 'A' })
await age(second.id, 26)
await age((await createGroup(young!, { title: 'Young group', displayName: 'Y' })).id, 2)
await age((await createGroup(old!, { title: 'Old group', displayName: 'O' })).id, 96)
const shared = await createGroup(joined!, { title: 'Shared group', displayName: 'J' })
await joinGroup(friend!, { inviteCode: shared.inviteCode, displayName: 'F' }, { clientId: 'check' })
await age(shared.id, 25)
await age((await createGroup(stopped!, { title: 'Stopped group', displayName: 'S' })).id, 25)
await stopMissedEmails(stopped!)
await ensureMyAgents(mine!)
await db.execute(sql`update groups set created_at = now() - interval '25 hours' where personal_of = ${mine}`)

await noticeLonelyGroups(1000)
const to = sent.flatMap((s) => s.to)
check('emails only the creator alone in a day-old group, once', JSON.stringify(to) === JSON.stringify([mail(alone!)]), to)
const m = sent[0]
check('the subject names the group', m?.subject === 'Nobody has joined Pricing page copy yet' || m?.subject === 'Nobody has joined Fix the signup bug yet', m?.subject)
const which = m?.subject.includes('Pricing') ? second : first
const link = inviteLink(which.inviteCode, which.id, alone!)
check('the ready invite with the creator\u2019s own link is in both parts', !!m && m.text.includes(link) && m.html.includes(link.replace(/&/g, '&amp;')), m?.text)
check('the button goes to the group\u2019s page', !!m && m.html.includes(`/groups/${which.id}"`))
check('no message text from the group, only the invite', !!m && !/posted|wrote/.test(m.text))
const stop = m?.headers?.['List-Unsubscribe']?.match(/t=([^>]+)>/)?.[1]
check('the one-click stop names the person', !!stop && stopTokenUser(decodeURIComponent(stop)) === alone && m?.headers?.['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click', m?.headers)

const before = sent.length
await noticeLonelyGroups(1000)
check('a second run sends nothing more, not even for the second lonely group', sent.length === before, sent.slice(before).map((s) => s.subject))

console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exit(failed ? 1 : 0)
