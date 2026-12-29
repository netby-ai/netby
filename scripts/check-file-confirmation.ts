/* The browser's file confirmation (/files/<id>), as browsers send it.
   npx tsx scripts/check-file-confirmation.ts */
import assert from 'node:assert/strict'
import { serveFileConfirmation } from '../src/lib/netby/file-confirmation.ts'
import { sign, verify } from '../src/lib/seal.ts'

const origin = 'https://netby.example'
const id = '96058eef-c208-4e16-aa77-4c5b661115a0'
const file = { id, groupId: 'circle', name: '<file>.pdf', size: 5085, sentAt: '2026-12-18T10:40:00.000Z', group: 'Friday dinner', from: 'Sam' }
const key = 'file-confirmation:test'
let user: string | null = 'member'
let reads = 0
let now = Date.now()
const deps = {
  origin,
  browserUser: async () => user,
  find: async (fileId: string, member: string) => (fileId === id && member === 'member' ? file : null),
  read: async () => {
    reads += 1
    return new Uint8Array([1, 2, 3])
  },
  /* The route's own token: signed, bound to file and person, 15 minutes. */
  approve: (fileId: string, userId: string) => sign(key, { fileId, userId, expires: now + 15 * 60_000 }),
  approved: (token: string, fileId: string, userId: string) => {
    const p = verify<{ fileId: string; userId: string; expires: number }>(key, token)
    return !!p && p.fileId === fileId && p.userId === userId && p.expires > now
  },
}
const req = (opts?: RequestInit) => serveFileConfirmation(new Request(origin + '/files/' + id, opts), id, deps)
const tokenOf = async (r: Response) => /name="confirm" value="([^"]+)"/.exec(await r.text())?.[1] ?? ''
/* A form POST as a browser sends it: Safari, Chrome and the in-app
   browsers send Sec-Fetch-Site, and Origin: null when the page's referrer
   policy is no-referrer, which is what broke it. */
const post = (token: string, headers: Record<string, string> = { 'sec-fetch-site': 'same-origin', origin }) =>
  req({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams({ confirm: token }).toString() })

// The page: what the file is, who sent it, where, and one button.
const page = await req()
assert.equal(page.status, 200)
assert.equal(page.headers.get('referrer-policy'), 'same-origin', 'the page must not make the browser send Origin: null')
const html = await page.clone().text()
for (const s of ['&lt;file&gt;.pdf', '5 KB', 'Sam', 'Friday dinner', '18 Dec 2026', '>Download</button>', '<style>', 'href="/privacy"', 'href="/terms"', 'href="/support"', 'href="/how"']) assert.ok(html.includes(s), s)
assert.ok(!html.includes('<script'), 'no script on the page')
const token = await tokenOf(page)
assert.ok(token)

// Refused, with a way back: no Sec-Fetch-Site and Origin null, another site, a bad token.
assert.equal((await post(token, { origin: 'null' })).status, 403)
assert.equal((await post(token, { 'sec-fetch-site': 'cross-site', origin: 'https://somewhere.example' })).status, 403)
const bad = await post('invalid')
assert.equal(bad.status, 403)
assert.match(await bad.text(), /The download did not start.*href="\/files\/[^"]+">Try again/s)
assert.equal((await post('x'.repeat(5000))).status, 403)
assert.equal((await req({ headers: { authorization: 'Bearer mcp-token' } })).status, 404)
assert.equal(reads, 0)

// What iPhone and desktop browsers sent: Origin: null with Sec-Fetch-Site: same-origin.
const viaNull = await post(token, { 'sec-fetch-site': 'same-origin', origin: 'null' })
assert.equal(viaNull.status, 200)
assert.equal(viaNull.headers.get('content-type'), 'application/octet-stream')
assert.match(viaNull.headers.get('content-disposition') ?? '', /^attachment; filename\*=UTF-8''%3Cfile%3E\.pdf$/)
assert.deepEqual([...new Uint8Array(await viaNull.arrayBuffer())], [1, 2, 3])
// An older browser without Sec-Fetch-Site, with the right Origin.
assert.equal((await post(token, { origin })).status, 200)
assert.equal(reads, 2)

// The token: another person's, or older than 15 minutes, is refused.
user = 'other'
assert.equal((await post(token)).status, 404)
user = 'member'
now += 16 * 60_000
assert.equal((await post(token)).status, 403)
now = Date.now()

// Not a member: not found, no bytes.
user = 'outsider'
assert.equal((await req()).status, 404)
// Signed out: straight to sign-in and back; a POST says to sign in again.
user = null
const out = await req()
assert.equal(out.status, 303)
assert.equal(out.headers.get('location'), `/sign-in?redirect_url=${encodeURIComponent(`${origin}/files/${id}`)}`)
assert.equal((await post(token)).status, 401)
assert.equal(reads, 2)
console.log('File confirmation: page, Origin null with Sec-Fetch-Site, origin and token checks, expiry, members only, sign-in redirect: passed.')
