/* Checks the email to someone whose apps did not pick up a message
   (src/lib/netby/missed.ts, docs/netby.md «Missed messages»), in-process
   against a real Postgres, with Resend replaced by a stand-in that keeps
   what would have been sent:

   - a message none of a person's apps has after 10 minutes sends one email:
     who wrote, the group, the group's link, the stop link and its
     one-click header, the tip for their app, and never the message's text;
   - a second message in the same group within 6 hours sends nothing more;
   - nothing for a message younger than 10 minutes, one any app read, one
     delivered by webhook, one in a group whose page was opened since, one
     the person answered after;
   - someone joining sends the group's creator one email («Ivy joined
     …»), and no other member;
   - nothing for someone who uses only the browser (they have their own
     email) or who stopped these emails;
   - the tip: dots for ChatGPT, «what's new» for Claude;
   - /unsubscribe: a GET only asks, the button and the mail app's one-click
     stop the emails, a token for nobody is refused, turning them back on
     only from the page itself.

   DATABASE_URL=postgres://… npx tsx scripts/check-missed.ts
   (a scratch database, migrated: it adds rows and deletes nothing) */

export {}

process.env.SEAL_KEY ??= 'netby-check-missed'
process.env.RESEND_API_KEY = 'check'
process.env.NETBY_DELIVERY_LOOP = 'off'
process.env.MCP_URL ??= 'https://netby.example/mcp'

/* Earlier runs leave rows in the scratch database: only this run's people count. */
const run = `${Date.now()}`
type Sent = { to: Array<string>; subject: string; text: string; html: string; headers?: Record<string, string> }
const sent: Array<Sent> = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url === 'https://api.resend.com/emails') {
    /* Only the missed-message email: the browser-only one (browser.ts)
       goes out on its own when a message is posted. */
    const body = JSON.parse(String(init?.body)) as Sent
    if ((body.subject.includes(' wrote in ') || body.subject.includes(' joined ')) && body.to[0]?.includes(run)) sent.push(body)
    return new Response('{"id":"check"}', { status: 200 })
  }
  if (url.startsWith('https://api.telegram.org')) return new Response('{"ok":false}', { status: 401 })
  return realFetch(input, init)
}) as typeof fetch

const { db } = await import('../src/db')
const { sql, eq, and } = await import('drizzle-orm')
const { authUsers, netbyApps, netbyInbox, netbyInboxReads } = await import('../src/db/schema')
const { createGroup, joinGroup, post } = await import('../src/lib/netby/store')
const { noticeMissed, stopToken, stopTokenUser, stopMissedEmails, resumeMissedEmails, missedEmail, headline } = await import('../src/lib/netby/missed')
const { serveUnsubscribe } = await import('../src/lib/netby/unsubscribe-page')

let failed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) {
    failed++
    if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 800))
  }
}

const id = (n: string) => `check_missed_${n}_${run}`
const [alice, bob, carol, dan, erin, fay, gus] = ['alice', 'bob', 'carol', 'dan', 'erin', 'fay', 'gus'].map(id)
const mail = (u: string) => `${u}@example.com`
await db.insert(authUsers).values([alice, bob, carol, dan, erin, fay, gus].map((u) => ({ id: u!, name: u!, email: mail(u!) })))
/* bob uses ChatGPT, carol Claude, dan ChatGPT, fay ChatGPT, gus ChatGPT;
   erin only the browser. alice writes. */
await db.insert(netbyApps).values([
  { userId: bob!, clientId: 'https://chatgpt.com/oauth/client.json' },
  { userId: carol!, clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata' },
  { userId: dan!, clientId: 'https://chatgpt.com/oauth/client.json' },
  { userId: fay!, clientId: 'https://chatgpt.com/oauth/client.json' },
  { userId: gus!, clientId: 'https://chatgpt.com/oauth/client.json' },
])

const SECRET = 'the secret dinner place is Nomad'
const g = await createGroup(alice!, { title: 'Friday dinner', displayName: 'Alice' })
for (const [u, name] of [
  [bob, 'Bob'],
  [carol, 'Carol'],
  [dan, 'Dan'],
  [erin, 'Erin'],
  [fay, 'Fay'],
  [gus, 'Gus'],
] as const)
  await joinGroup(u!, { inviteCode: g.inviteCode, displayName: name }, { clientId: 'check' })

/* Posts a message and makes it `minutes` old. */
async function message(by: string, text: string, minutes: number) {
  const before = (await db.execute(sql`select coalesce(max(seq), 0)::bigint as s from inbox`)).rows[0] as { s: string }
  await post(by, { groupId: g.id, text })
  const rows = await db.select().from(netbyInbox).where(and(eq(netbyInbox.groupId, g.id), sql`${netbyInbox.seq} > ${Number(before.s)}`))
  await db.execute(sql`update posts set created_at = now() - ${`${minutes} minutes`}::interval where id = ${rows[0]!.postId}::uuid`)
  return rows
}
const forUser = (rows: Array<{ seq: number; userId: string }>, u: string) => rows.find((r) => r.userId === u)!

console.log('young messages wait')
await message(alice!, SECRET, 5)
await noticeMissed()
check('nothing for a message 5 minutes old', sent.length === 0, sent.map((s) => s.to))

console.log('an old message')
const rows = await message(alice!, SECRET, 11)
/* carol's Claude read it; dan's dots was woken; fay opened the page;
   gus answered in the group. */
const dRow = forUser(rows, dan!)
await db.insert(netbyInboxReads).values({ seq: forUser(rows, carol!).seq, clientId: 'x' })
await db.execute(sql`insert into deliveries (subscription_id, webhook_id, seq, status) values ('sub_check', 'msg_check', ${dRow.seq}, 'delivered')`)
await db.execute(sql`insert into web_notices (user_id, group_id, seen_at) values (${fay}, ${g.id}::uuid, now())`)
await post(gus!, { groupId: g.id, text: 'ok' })
await noticeMissed()
const to = sent.flatMap((s) => s.to)
check('one email, to bob only (carol read, dan woken, fay opened, gus answered, erin uses the browser)', to.length === 1 && to[0] === mail(bob!), to)
const m = sent.find((s) => s.to[0] === mail(bob!))
check('the subject names who wrote and the group', m?.subject === 'Alice wrote in Friday dinner', m?.subject)
check('the message text is in neither part', !!m && !m.text.includes(SECRET) && !m.html.includes(SECRET))
check('the group link is in both parts', !!m && m.text.includes(`/groups/${g.id}`) && m.html.includes(`/groups/${g.id}`))
check('the tip for ChatGPT asks dots to subscribe, and says only dots wakes', !!m && /Subscribe to new Netby messages \(inbox\.received\)/.test(m.text) && /works only in dots/.test(m.text))
const stop = m?.headers?.['List-Unsubscribe']?.slice(1, -1) ?? ''
check('List-Unsubscribe with one-click', /\/unsubscribe\?t=/.test(stop) && m?.headers?.['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click', m?.headers)

console.log('quiet for 6 hours')
const before = sent.length
await message(alice!, 'and one more thing', 12)
await noticeMissed()
check('a second message within 6 hours sends bob nothing more', !sent.slice(before).some((s) => s.to[0] === mail(bob!)), sent.slice(before).map((s) => s.to))
check('carol, who read the first, gets one for the second', sent.slice(before).some((s) => s.to[0] === mail(carol!)))

console.log('Claude, and after 6 hours')
const c = sent.slice(before).find((s) => s.to[0] === mail(carol!))
const b1 = sent.length
await db.execute(sql`update missed_notices set notified_at = now() - interval '7 hours' where group_id = ${g.id}::uuid`)
await message(alice!, SECRET, 11)
await noticeMissed()
check('carol gets one, with the tip for Claude', !!c && /Claude does not wake up/.test(c.text) && /What’s new on Netby\?/.test(c.text), c?.text)
const b = sent.slice(b1).find((s) => s.to[0] === mail(bob!))
check('after 6 hours bob gets one more, counting what he missed', !!b && b.text.includes('the 3 messages'), b?.text.split('\n').slice(0, 6))

console.log('stopping')
const token = stopToken(bob!)
check('the token names bob', stopTokenUser(token) === bob)
check('a forged token names nobody', stopTokenUser(token.replace(/.$/, (x) => (x === 'A' ? 'B' : 'A'))) === null && stopTokenUser('x.y') === null)
const deps = { origin: 'https://netby.example', userOf: stopTokenUser, stop: stopMissedEmails, resume: resumeMissedEmails }
const optedOut = async (u: string) => ((await db.execute(sql`select 1 from email_opt_outs where user_id = ${u} and kind = 'missed'`)).rows.length > 0)
const url = `https://netby.example/unsubscribe?t=${encodeURIComponent(token)}`
let res = await serveUnsubscribe(new Request(url), deps)
check('a GET only asks', res.status === 200 && (await res.text()).includes('Stop these emails') && !(await optedOut(bob!)))
res = await serveUnsubscribe(new Request('https://netby.example/unsubscribe?t=nope'), deps)
check('a bad token is refused', res.status === 404)
res = await serveUnsubscribe(new Request(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://mail.example' }, body: 'List-Unsubscribe=One-Click' }), deps)
check('the mail app’s one-click stops them', res.status === 200 && (await optedOut(bob!)))
res = await serveUnsubscribe(new Request(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'cross-site' }, body: 'action=resume' }), deps)
check('turning them back on from another site is refused', res.status === 403 && (await optedOut(bob!)))
res = await serveUnsubscribe(new Request(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' }, body: 'action=resume' }), deps)
check('turning them back on from the page works', res.status === 200 && !(await optedOut(bob!)))
res = await serveUnsubscribe(new Request(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' }, body: 'action=stop' }), deps)
check('the page’s button stops them', res.status === 200 && (await res.text()).includes('Turn them back on') && (await optedOut(bob!)))
await db.execute(sql`update missed_notices set notified_at = now() - interval '7 hours' where group_id = ${g.id}::uuid`)
const b2 = sent.length
await message(alice!, SECRET, 11)
await noticeMissed()
check('nothing for bob once he stopped them', !sent.slice(b2).some((s) => s.to[0] === mail(bob!)))

console.log('someone joined')
const [hank, ivy, jo] = ['hank', 'ivy', 'jo'].map(id)
await db.insert(authUsers).values([hank, ivy, jo].map((u) => ({ id: u!, name: u!, email: mail(u!) })))
await db.insert(netbyApps).values([hank, ivy, jo].map((u) => ({ userId: u!, clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata' })))
const g2 = await createGroup(hank!, { title: 'Release plan', displayName: 'Hank' })
await joinGroup(jo!, { inviteCode: g2.inviteCode, displayName: 'Jo' }, { clientId: 'check' })
await db.execute(sql`update posts set created_at = now() - interval '30 minutes' where group_id = ${g2.id}::uuid and kind = 'joined'`)
await db.execute(sql`insert into inbox_reads (seq, client_id) select seq, 'x' from inbox where group_id = ${g2.id}::uuid`)
await joinGroup(ivy!, { inviteCode: g2.inviteCode, displayName: 'Ivy' }, { clientId: 'check' })
await db.execute(sql`update posts set created_at = now() - interval '11 minutes' where group_id = ${g2.id}::uuid and kind = 'joined' and author_id = ${ivy}`)
const j0 = sent.length
await noticeMissed()
const joined = sent.slice(j0)
const toHank = joined.find((s) => s.to[0] === mail(hank!))
check('the creator gets one email when someone joins', joined.length === 1 && !!toHank, joined.map((s) => s.to))
check('it says who joined which group', toHank?.subject === 'Ivy joined Release plan', toHank?.subject)
check('it links the group and asks the creator to tell their agent', !!toHank && toHank.text.includes(`/groups/${g2.id}`) && /Tell your agent what you want/.test(toHank.text) && toHank.html.includes('Open the group on Netby'), toHank?.text.split('\n').slice(0, 6))
check('Jo, who is not the creator, gets nothing for Ivy joining', !joined.some((s) => s.to[0] === mail(jo!)))

console.log('the email itself')
check('headline: two authors, more, long names', headline(['A', 'B'], 'G') === 'A and B wrote in G' && headline(['A', 'B', 'C'], 'G') === 'A and 2 others wrote in G' && headline(['x'.repeat(50)], 'G').length < 50)
const e = missedEmail({ group: '<b>Trip</b>\nBcc: x', authors: ['<i>Sam</i>'], messages: 2, link: 'https://netby.example/groups/1', stopLink: 'https://netby.example/unsubscribe?t=a', tip: { kind: 'ask', app: null, bot: 'netbybot' } })
check('names and titles are escaped in the HTML and kept to one line', !e.html.includes('<b>Trip') && !e.html.includes('<i>Sam') && !e.subject.includes('\n'), e.subject)
check('plural: read them', e.html.includes('Read them on Netby') && e.text.includes('the 2 messages'))

console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
