/* Checks invite links and the browser as a client (src/lib/netby/invite.ts,
   invite-page.ts, browser.ts; docs/netby.md, «Invite links» and «The
   browser»), against a real Postgres:

   - a link names the member who sent it, and a join through it records
     who and how (agent, Telegram, browser); a forged or foreign ref names
     nobody;
   - the invite page: who invited you, three ways in, a preview that names
     no group, opens counted but not previewers', a join from the page;
   - writing from the group's page, marked as typed by hand;
   - reads in the browser count only for someone who uses Netby only there;
   - one email per group until the page is opened.

   DATABASE_URL=postgres://… npx tsx scripts/check-invites.ts
   (a migrated scratch database; it writes its own rows only) */
import { randomBytes } from 'node:crypto'

process.env.SEAL_KEY ??= randomBytes(32).toString('base64')
process.env.NETBY_DELIVERY_LOOP = 'off'
process.env.MCP_URL = 'https://netby.example/mcp'

const { and, eq, inArray, sql } = await import('drizzle-orm')
const { db } = await import('../src/db')
const { authUsers, inviteOpens, netbyApps, netbyGroups, netbyInboxReads, netbyInbox, netbyMembers, netbyPosts, webNotices } = await import('../src/db/schema')
const { createGroup, joinGroup, myAgentsId, post, readInbox, WEB_CLIENT, NetbyError } = await import('../src/lib/netby/store')
const { inviteLink, inviteRef, inviterOf, parseInvite, parseTelegramPayload, telegramPayload } = await import('../src/lib/netby/invite')
const { serveInvite } = await import('../src/lib/netby/invite-page')
const { browserName, browserOnly, markReadInBrowser, postFromBrowser, noticeBrowserOnly } = await import('../src/lib/netby/browser')
const { forgetDelivered } = await import('../src/lib/netby/content')

let failed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) {
    failed++
    if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 800))
  }
}
const settle = () => new Promise((r) => setTimeout(r, 300))

const run = `${Date.now()}`
const alice = `check_inv_alice_${run}`
const bob = `check_inv_bob_${run}`
const carol = `check_inv_carol_${run}`
const erin = `check_inv_erin_${run}`
const fay = `check_inv_fay_${run}`
await db.insert(authUsers).values([
  { id: erin, name: 'Erin <Tester>', email: `erin_${run}@example.com` },
  { id: fay, name: '', email: `fay.k_${run}@example.com` },
])
/* bob and carol use an agent; erin and fay only the browser. */
await db.insert(netbyApps).values([{ userId: bob, clientId: 'check' }, { userId: carol, clientId: 'check' }])

const memberOf = async (groupId: string, userId: string) => (await db.select().from(netbyMembers).where(and(eq(netbyMembers.groupId, groupId), eq(netbyMembers.userId, userId))))[0]

console.log('links')
const g = await createGroup(alice, { title: 'Dinner on Friday', displayName: 'Alice' })
const link = inviteLink(g.inviteCode, g.id, alice)
const ref = inviteRef(g.id, alice)
check('the link is netby.ai/join/<code>?by=<12 hex>', link === `https://netby.example/join/${g.inviteCode}?by=${ref}` && /^[0-9a-f]{12}$/.test(ref), link)
check('the ref is found again among the members', inviterOf(g.id, ref, [bob, alice]) === alice)
check('a ref made for another group names nobody', inviterOf(g.id, inviteRef('00000000-0000-4000-8000-000000000000', alice), [alice]) === null)
check('a ref that is not 12 hex names nobody', inviterOf(g.id, 'alice', [alice]) === null && inviterOf(g.id, null, [alice]) === null)
check('parseInvite: the whole link, with or without https, the bare code in lower case', JSON.stringify(parseInvite(link)) === JSON.stringify({ code: g.inviteCode, ref }) && parseInvite(`netby.example/join/${g.inviteCode.toLowerCase()}`)?.code === g.inviteCode && parseInvite(g.inviteCode.toLowerCase())?.ref === null)
check('parseInvite: the first form of the link, /j/<code>, still works', parseInvite(`https://netby.example/j/${g.inviteCode}?by=${ref}`)?.ref === ref)
check('parseInvite: anything else is null', parseInvite('hello') === null && parseInvite('https://netby.example/groups') === null && parseInvite('ABCD234') === null)
check('Telegram payload: <code>_<ref>, and back', parseTelegramPayload(telegramPayload(g.inviteCode, ref))?.ref === ref && parseTelegramPayload(g.inviteCode)?.ref === null && parseTelegramPayload('not a code') === null && telegramPayload(g.inviteCode, 'bad') === g.inviteCode)

console.log('joins')
await joinGroup(bob, { inviteCode: link, displayName: 'Bob' }, { clientId: 'check' })
let m = await memberOf(g.id, bob)
check('bob joins with the link: invited by alice, with an agent', m?.invitedBy === alice && m?.joinedVia === 'agent', m)
await joinGroup(carol, { inviteCode: g.inviteCode, displayName: 'Carol' }, { clientId: 'check' })
m = await memberOf(g.id, carol)
check('carol joins with the bare code: invited by nobody known', m?.invitedBy === null && m?.joinedVia === 'agent', m)
let refused = false
try {
  await joinGroup(fay, { inviteCode: 'not a code', displayName: 'Fay' })
} catch (e) {
  refused = e instanceof NetbyError
}
check('something that is no code or link is refused', refused)

console.log('the invite page')
const origin = 'https://netby.example'
const asBrowser = { 'user-agent': 'Mozilla/5.0 (iPhone) Safari/605.1' }
const opensOf = async () => (await db.select({ n: sql<number>`coalesce(sum(${inviteOpens.opens}), 0)::int` }).from(inviteOpens).where(eq(inviteOpens.groupId, g.id)))[0]!.n
const visit = (userId: string | null, init: { method?: string; headers?: Record<string, string>; body?: string; path?: string } = {}) =>
  serveInvite(new Request(`${origin}${init.path ?? `/join/${g.inviteCode}?by=${ref}`}`, { method: init.method ?? 'GET', headers: init.headers ?? asBrowser, body: init.body }), (init.path ?? `/join/${g.inviteCode}`).split('/')[2]!.split('?')[0]!, {
    origin,
    browserUser: async () => userId,
    bot: async () => 'netby_test_bot',
  })
let res = await visit(null)
let html = await res.text()
check('a stranger sees who invited them to which group', res.status === 200 && html.includes('Alice invited you to Dinner on Friday') && html.includes('3 people are in this group'), html.slice(0, 400))
check('Telegram: the bot with <code>_<ref>', html.includes(`https://t.me/netby_test_bot?start=${g.inviteCode}_${ref}`))
check('it says why: the inviter\'s agent and yours work on it together', html.includes('Alice&#39;s AI agent and yours work on this together') || html.includes("Alice's AI agent and yours work on this together"), html.match(/card-lede">[^<]*/)?.[0])
check('the browser: sign in and come back here', html.includes(`/sign-in?redirect_url=${encodeURIComponent(`/join/${g.inviteCode}?by=${ref}`)}`))
check('an agent: the sentence with the link', html.includes(`Join the Netby group ${origin}/join/${g.inviteCode}?by=${ref}`))
const headPart = html.slice(0, html.indexOf('</head>'))
check('the preview and the tab name no group and no inviter', headPart.includes('An invitation to a group on Netby') && !headPart.includes('Dinner') && !headPart.includes('Alice') && headPart.includes('noindex'))
check('no script, framing refused', !html.includes('<script') && (res.headers.get('content-security-policy') ?? '').includes("frame-ancestors 'none'"))
check('the open is counted', (await opensOf()) === 1)
await visit(null, { headers: { 'user-agent': 'WhatsApp/2.23.20.0 A' } })
await visit(null, { headers: { 'user-agent': 'TelegramBot (like TwitterBot)' } })
await visit(null, { method: 'HEAD' })
check('previews and HEAD are not counted', (await opensOf()) === 1)
res = await visit(null, { path: `/join/${g.inviteCode}?by=000000000000` })
html = await res.text()
check('a ref that names nobody: the creator as the inviter, the code alone for Telegram', html.includes('Alice invited you to Dinner on Friday') && html.includes(`start=${g.inviteCode}"`) && !html.includes('by=000000000000'))
res = await visit(null, { path: '/join/ZZZZ2222' })
check('a code no group has: one page saying the link does not work', res.status === 404 && (await res.text()).includes('This invite link does not work'))
res = await visit(null, { path: `/join/${(await db.select().from(netbyGroups).where(eq(netbyGroups.createdBy, alice)))[0]!.inviteCode.toLowerCase()}` })
check('the code in lower case works', res.status === 200)
res = await visit(bob)
check('a member is offered the group', (await res.text()).includes('You are already in this group') )
res = await visit(erin)
html = await res.text()
check('someone signed in is offered Join under their account name, cleaned', html.includes('Join as Erin Tester'), html.match(/Join as [^<]*/)?.[0])
check('someone signed in joins with one press: Join is the primary, before Telegram', /btn-primary[^>]*>Join as Erin Tester/.test(html) && html.indexOf('Join as Erin Tester') < html.indexOf('Open in Telegram'), html.match(/<button[^>]*>Join as [^<]*/)?.[0])
check('browserName: an empty name falls back to the email', (await browserName(fay)).startsWith('fay.k'))

const form = `by=${ref}`
res = await visit(erin, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'cross-site' }, body: form })
check('a POST from another site is refused', res.status === 403 && !(await memberOf(g.id, erin)))
res = await visit(null, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' }, body: form })
check('a POST signed out goes to sign in', res.status === 303 && (res.headers.get('location') ?? '').includes('/sign-in?redirect_url='))
res = await visit(erin, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' }, body: form })
m = await memberOf(g.id, erin)
check('erin joins from the page: to the group, invited by alice, in the browser', res.status === 303 && res.headers.get('location') === `/groups/${g.id}` && m?.invitedBy === alice && m?.joinedVia === 'web' && m?.displayName === 'Erin Tester', { status: res.status, m })

console.log('the browser')
check('erin uses only the browser; bob and carol have an agent; alice none either', (await browserOnly(erin)) && !(await browserOnly(bob)) && (await browserOnly(alice)))
check('a Telegram-only account is not a browser user', !(await browserOnly('telegram:42')))
const sent = await postFromBrowser(erin, g.id, 'Friday works for me after 7.')
const [aliceItem] = (await readInbox(alice, 'check', { groupId: g.id, unreadOnly: true, limit: 50 })).filter((i) => i.kind === 'message') as Array<Record<string, unknown>>
check('a message from the page reaches the others as typed by hand on netby.ai', !!sent && aliceItem?.byHand === true && aliceItem?.via === 'web' && /netby\.ai/.test(String(aliceItem?.byHandNote)) && aliceItem?.text === 'Friday works for me after 7.', aliceItem)
const [erinPost] = await db.select().from(netbyPosts).where(and(eq(netbyPosts.groupId, g.id), eq(netbyPosts.authorId, erin), eq(netbyPosts.kind, 'message')))
check('it is written as the browser app', erinPost?.via === 'web' && erinPost?.clientId === WEB_CLIENT)
refused = false
try {
  await postFromBrowser(erin, myAgentsId(erin), 'hi')
} catch (e) {
  refused = e instanceof NetbyError
}
check('the page does not write to My agents', refused)

/* bob writes: erin, alice and carol get it. */
const before = new Date()
await post(bob, { groupId: g.id, text: 'Which place?' }, { clientId: 'check' })
await settle()
let [notice] = await db.select().from(webNotices).where(and(eq(webNotices.userId, erin), eq(webNotices.groupId, g.id)))
check('erin, browser only, is due an email', !!notice?.notifiedAt, notice)
const noticesOfAgents = await db.select().from(webNotices).where(and(inArray(webNotices.userId, [bob, carol]), eq(webNotices.groupId, g.id)))
check('people with an agent get none', noticesOfAgents.length === 0)
const first = notice!.notifiedAt!.getTime()
await post(bob, { groupId: g.id, text: 'Or Saturday?' }, { clientId: 'check' })
await settle()
;[notice] = await db.select().from(webNotices).where(and(eq(webNotices.userId, erin), eq(webNotices.groupId, g.id)))
check('a second message before she looks: no second email', notice!.notifiedAt!.getTime() === first)

await markReadInBrowser(erin, g.id, before, null)
;[notice] = await db.select().from(webNotices).where(and(eq(webNotices.userId, erin), eq(webNotices.groupId, g.id)))
const erinReads = await db
  .select({ seq: netbyInboxReads.seq })
  .from(netbyInboxReads)
  .innerJoin(netbyInbox, eq(netbyInbox.seq, netbyInboxReads.seq))
  .where(and(eq(netbyInbox.userId, erin), eq(netbyInbox.groupId, g.id), eq(netbyInboxReads.clientId, WEB_CLIENT)))
check('opening the page: seen, and bob\'s two messages read by the browser', !!notice?.seenAt && erinReads.length === 2, { notice, n: erinReads.length })

await markReadInBrowser(carol, g.id, before, null)
const carolReads = await db.select({ seq: netbyInboxReads.seq }).from(netbyInboxReads).innerJoin(netbyInbox, eq(netbyInbox.seq, netbyInboxReads.seq)).where(and(eq(netbyInbox.userId, carol), eq(netbyInboxReads.clientId, WEB_CLIENT)))
check('carol has an agent: the page marks nothing read for her', carolReads.length === 0)

/* Once everyone has read it, the text goes, as for any app. */
await readInbox(alice, 'check', { groupId: g.id, unreadOnly: true, limit: 50 })
await readInbox(carol, 'check', { groupId: g.id, unreadOnly: true, limit: 50 })
await forgetDelivered() /* the sweep: a read deletes nothing itself */
const bobs = await db.select().from(netbyPosts).where(and(eq(netbyPosts.groupId, g.id), eq(netbyPosts.authorId, bob), eq(netbyPosts.kind, 'message')))
check("with erin's read in the browser, bob's messages are deleted once all have read them", bobs.length === 2 && bobs.every((p) => p.contentDeletedAt !== null), bobs.map((p) => p.contentDeletedAt))

/* The quiet hour: seen now, but the last email was under an hour ago. */
await post(bob, { groupId: g.id, text: 'Pizza?' }, { clientId: 'check' })
await settle()
;[notice] = await db.select().from(webNotices).where(and(eq(webNotices.userId, erin), eq(webNotices.groupId, g.id)))
check('seen, but emailed less than an hour ago: no email yet', notice!.notifiedAt!.getTime() === first)
await db.update(webNotices).set({ notifiedAt: new Date(Date.now() - 2 * 3600_000), seenAt: new Date(Date.now() - 3600_000) }).where(and(eq(webNotices.userId, erin), eq(webNotices.groupId, g.id)))
await noticeBrowserOnly((await db.select({ seq: netbyInbox.seq, userId: netbyInbox.userId, groupId: netbyInbox.groupId }).from(netbyInbox).where(eq(netbyInbox.userId, erin))).slice(-1))
;[notice] = await db.select().from(webNotices).where(and(eq(webNotices.userId, erin), eq(webNotices.groupId, g.id)))
check('seen since the last email, over an hour ago: the next message emails again', notice!.notifiedAt!.getTime() > Date.now() - 60_000)

await db.delete(netbyGroups).where(eq(netbyGroups.id, g.id))
check('the group\'s opens and notices go with it', (await db.select().from(inviteOpens).where(eq(inviteOpens.groupId, g.id))).length === 0 && (await db.select().from(webNotices).where(eq(webNotices.groupId, g.id))).length === 0)
await db.delete(netbyApps).where(inArray(netbyApps.userId, [bob, carol]))
await db.delete(authUsers).where(inArray(authUsers.id, [erin, fay]))

console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
