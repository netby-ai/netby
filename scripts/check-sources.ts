/* Checks where new people come from (src/lib/netby/sources.ts, docs/netby.md
   «Where people come from») and starting a group in the browser
   (browser.ts), in-process against a real Postgres:

   - a marked page (/?from=Instagram) sets the cookie once, for a page and
     not for /api or /mcp, and a browser that has a mark keeps its first;
   - the front page shown with no mark is marked «direct», not other pages
     and not when it sends someone signed in to /groups;
   - /admin's days count today's visits and accounts;
   - a junk mark is ignored;
   - a crawler, a link preview or a script is not counted, an in-app
     browser is;
   - an account made by an emailed code in a browser with the cookie keeps
     the mark (auth_users.came_from), one made without it has none, and a
     request body cannot set it;
   - /admin's rows count the visit, the account and whether it is in a group;
   - a group started in the browser has the person as its only member, under
     the name they join under in the browser.

   DATABASE_URL=postgres://… npx tsx scripts/check-sources.ts
   (a scratch database, migrated: it adds rows and deletes nothing) */
import { randomBytes } from 'node:crypto'

process.env.SEAL_KEY ??= 'netby-check-sources'
process.env.AUTH_BASE_URL ??= 'http://localhost:3000'
process.env.AUTH_ISSUER ??= 'http://localhost:3000'

const { auth } = await import('../src/lib/auth/server')
const { cookieMark, countVisit, funnelOf, markOf, markToSet, sourceCookie, sourcesOf } = await import('../src/lib/netby/sources')
const { createFromBrowser } = await import('../src/lib/netby/browser')
const { listGroups } = await import('../src/lib/netby/store')
const { db } = await import('../src/db')
const { authUsers } = await import('../src/db/schema')
const { eq } = await import('drizzle-orm')

let failed = 0
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) {
    failed++
    if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 800))
  }
}

const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1'
const page = (path: string, cookie?: string, ua: string | null = BROWSER) => new Request(`http://localhost:3000${path}`, { headers: { accept: 'text/html,application/xhtml+xml', ...(ua ? { 'user-agent': ua } : {}), ...(cookie ? { cookie } : {}) } })

check('a marked page sets the mark, lowercased', markToSet(page('/?from=Instagram')) === 'instagram')
check('a marked page deeper in the site too', markToSet(page('/sign-in?from=tiktok')) === 'tiktok')
check('the front page with no mark is marked direct', markToSet(page('/')) === 'direct')
check('not when the front page sends someone signed in on', markToSet(page('/'), 307) === null)
check('another page with no mark, nothing set', markToSet(page('/sign-in')) === null && markToSet(page('/join/ABCD2345')) === null)
check('a junk mark is ignored', markToSet(page('/?from=%3Cscript%3E')) === null && markOf('a'.repeat(40)) === null)
check('not for /api or /mcp', markToSet(page('/api/auth/session?from=instagram')) === null && markToSet(page('/mcp?from=instagram')) === null)
check('not for a request that is not a page', markToSet(new Request('http://localhost:3000/?from=instagram', { headers: { accept: 'application/json' } })) === null)
check('a crawler or link preview is not counted', ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'TelegramBot (like TwitterBot)', 'facebookexternalhit/1.1', 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0)', 'curl/8.5.0', 'python-requests/2.32', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0 Safari/537.36'].every((ua) => markToSet(page('/', undefined, ua)) === null && markToSet(page('/?from=instagram', undefined, ua)) === null))
check('a request with no User-Agent is not counted', markToSet(page('/', undefined, null)) === null)
check('in-app browsers still count', markToSet(page('/', undefined, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22C152 Instagram 360.0.0.0')) === 'direct' && markToSet(page('/', undefined, 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36 Telegram-Android/11.5.3')) === 'direct')
check('a browser with a mark keeps its first', markToSet(page('/?from=tiktok', 'a=1; netby_from=instagram')) === null)
check('the cookie is read back', cookieMark('a=1; netby_from=instagram; b=2') === 'instagram' && cookieMark('netby_from=%3Cx%3E') === null)
const set = sourceCookie('instagram', { secure: true, domain: 'netby.ai' })
check('the cookie: 30 days, HttpOnly, Lax, Secure, domain', /Max-Age=2592000/.test(set) && /HttpOnly/.test(set) && /SameSite=Lax/.test(set) && /Secure/.test(set) && /Domain=netby\.ai/.test(set), set)

/* A mark unique to this run, so earlier runs do not change the counts. */
const mark = `check-${randomBytes(3).toString('hex')}`
await countVisit(mark)
await countVisit(mark)

/* An account made by an emailed code (the way most people sign up). */
async function signUp(email: string, cookie: string | null, extra: Record<string, unknown> = {}) {
  const a = auth()
  const otp = await (a.api as unknown as { createVerificationOTP: (o: { body: { email: string; type: string } }) => Promise<string> }).createVerificationOTP({ body: { email, type: 'sign-in' } })
  const res = await a.handler(
    new Request('http://localhost:3000/api/auth/sign-in/email-otp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3000', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify({ email, otp, ...extra }),
    }),
  )
  const [u] = await db.select().from(authUsers).where(eq(authUsers.email, email))
  return { status: res.status, user: u }
}

const tag = randomBytes(4).toString('hex')
const marked = await signUp(`marked-${tag}@example.com`, `netby_from=${mark}`)
check('an account made with the cookie keeps the mark', marked.status === 200 && marked.user?.cameFrom === mark, { status: marked.status, cameFrom: marked.user?.cameFrom })
const plain = await signUp(`plain-${tag}@example.com`, null)
check('an account made without it has none', plain.status === 200 && plain.user?.cameFrom === null, { status: plain.status, cameFrom: plain.user?.cameFrom })
const forged = await signUp(`forged-${tag}@example.com`, null, { cameFrom: 'forged' })
check('a request body cannot set the mark', forged.user?.cameFrom == null, { status: forged.status, cameFrom: forged.user?.cameFrom })

let rows = await sourcesOf()
let row = rows.find((r) => r.source === mark)
check('/admin counts the visits and the account', row?.visits.all === 2 && row.visits.week === 2 && row.signups.all === 1 && row.signups.week === 1 && row.inGroup === 0, row)
check('people with no mark come last', rows.at(-1)?.source === null, rows.map((r) => r.source))
let today = (await funnelOf())[0]!
check('/admin days: 14 rows, today first, with the visits by mark and the accounts', (await funnelOf()).length === 14 && today.arrived[mark] === 2 && today.accounts >= 3, today)
const groupsBefore = today.firstGroup

/* Starting a group in the browser. */
const g = await createFromBrowser(marked.user!.id, 'Dinner on Friday')
const mine = await listGroups(marked.user!.id, 'web')
const it = mine.find((x) => x.groupId === g.id)
check('a group started in the browser has the person as its only member', !!it && it.title === 'Dinner on Friday' && it.members.length === 1 && it.members[0]!.you && it.members[0]!.name === `marked-${tag}`, it)
const link = it && 'inviteLink' in it ? it.inviteLink : undefined
check('and an invite link', typeof link === 'string' && /\/join\/[A-Z2-9]{8}\?by=[0-9a-f]{12}$/.test(link), link)

rows = await sourcesOf()
row = rows.find((r) => r.source === mark)
check('/admin counts the account as in a group', row?.inGroup === 1, row)
today = (await funnelOf())[0]!
check('/admin days count their first group today', today.firstGroup === groupsBefore + 1, { before: groupsBefore, after: today.firstGroup })

console.log(failed ? `\n${failed} failed` : '\nall passed')
process.exit(failed ? 1 : 0)
