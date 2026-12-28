/* Checks the one email to someone in no group with anyone yet
   (src/lib/netby/welcome.ts, docs/netby.md «The first group»), in-process
   against a real Postgres, with Resend replaced by a stand-in that keeps
   what would have been sent:

   - an account 40 minutes old, in no group, gets one email: the subject,
     the prompt to give the agent, the button to /groups, the stop link
     and its one-click header;
   - a second run sends nothing more;
   - someone whose only group is My agents gets it too;
   - nothing for an account 10 minutes old, one three days old, one in a
     group with someone else, one that stopped Netby's emails.

   DATABASE_URL=postgres://… npx tsx scripts/check-welcome.ts
   (a scratch database, migrated: it adds rows and deletes nothing) */

export {}

process.env.SEAL_KEY ??= 'netby-check-welcome'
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
const { noticeWelcome, FIRST_GROUP_PROMPT } = await import('../src/lib/netby/welcome')
const { stopMissedEmails, stopTokenUser } = await import('../src/lib/netby/missed')

let failed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) {
    failed++
    if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 800))
  }
}

const id = (n: string) => `check_welcome_${n}_${run}`
const people = ['alone', 'mine', 'young', 'old', 'grouped', 'friend', 'stopped'] as const
const [alone, mine, young, old, grouped, friend, stopped] = people.map(id)
const mail = (u: string) => `${u}@example.com`
await db.insert(authUsers).values([alone, mine, young, old, grouped, friend, stopped].map((u) => ({ id: u!, name: u!, email: mail(u!) })))
const age = (u: string, minutes: number) => db.execute(sql`update auth_users set created_at = now() - ${`${minutes} minutes`}::interval where id = ${u}`)
for (const u of [alone, mine, grouped, friend, stopped]) await age(u!, 40)
await age(young!, 10)
await age(old!, 3 * 24 * 60)

await ensureMyAgents(mine!)
const g = await createGroup(grouped!, { title: 'Friday dinner', displayName: 'G' })
await joinGroup(friend!, { inviteCode: g.inviteCode, displayName: 'F' }, { clientId: 'check' })
await stopMissedEmails(stopped!)

await noticeWelcome(1000)
const to = sent.flatMap((s) => s.to).sort()
check('emails only the two who are alone (one with My agents)', JSON.stringify(to) === JSON.stringify([mail(alone!), mail(mine!)].sort()), to)
const m = sent.find((s) => s.to[0] === mail(alone!))
check('the subject', m?.subject === 'Start your first Netby group', m?.subject)
check('the prompt is in both parts', !!m && m.text.includes(FIRST_GROUP_PROMPT) && m.html.includes(FIRST_GROUP_PROMPT))
check('the button goes to /groups', !!m && /href="[^"]*\/groups"/.test(m.html))
const stop = m?.headers?.['List-Unsubscribe']?.match(/t=([^>]+)>/)?.[1]
check('the one-click stop names the person', !!stop && stopTokenUser(decodeURIComponent(stop)) === alone && m?.headers?.['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click', m?.headers)

const before = sent.length
await noticeWelcome(1000)
check('a second run sends nothing more', sent.length === before, sent.slice(before).map((s) => s.to))

console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exit(failed ? 1 : 0)
