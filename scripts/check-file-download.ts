/* The agent's download link (/f/<token>/<name>), src/lib/netby/file-download.ts.
   npx tsx scripts/check-file-download.ts */
import assert from 'node:assert/strict'
import { AGENT_LINK_MINUTES, issueAgentLink, serveAgentDownload } from '../src/lib/netby/file-download.ts'

const origin = 'https://netby.example'
const key = 'file-download:test'
const file = { id: '96058eef-c208-4e16-aa77-4c5b661115a0', groupId: 'circle', name: 'Счёт (март).docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 3 }
let now = Date.parse('2026-12-18T10:00:00Z')
let members = new Set(['member'])
let reads = 0
const logged: Array<string> = []
const deps = {
  key,
  now: () => now,
  find: async (fileId: string, userId: string) => (fileId === file.id && members.has(userId) ? file : null),
  read: async () => {
    reads += 1
    return new Uint8Array([1, 2, 3])
  },
  log: (l: string) => logged.push(l),
}
const tokenOf = (url: string) => new URL(url).pathname.split('/')[2]!
const get = (url: string, method = 'GET') => serveAgentDownload(new Request(url, { method }), tokenOf(url), deps)

// Issued for a member: on our host, the name last, 15 minutes, nothing readable in it.
const link = issueAgentLink(origin, key, file, 'member', now)
const url = new URL(link.downloadUrl)
assert.equal(url.origin, origin)
assert.equal(decodeURIComponent(url.pathname.split('/')[3]!), file.name)
assert.equal(Date.parse(link.expiresAt) - now, AGENT_LINK_MINUTES * 60_000)
assert.equal(AGENT_LINK_MINUTES, 15)
assert.ok(!link.downloadUrl.includes('member') && !link.downloadUrl.includes(file.id), 'the token does not show who or which file')
assert.ok(!Buffer.from(tokenOf(link.downloadUrl).split('.').pop()!, 'base64url').toString().includes('member'))

// A plain GET, no cookie, no header: the bytes, with their type.
const ok = await get(link.downloadUrl)
assert.equal(ok.status, 200)
assert.deepEqual(new Uint8Array(await ok.arrayBuffer()), new Uint8Array([1, 2, 3]))
assert.equal(ok.headers.get('content-type'), file.mimeType)
assert.match(ok.headers.get('content-disposition') ?? '', /^attachment; filename\*=UTF-8''%D0%A1/)
assert.equal(ok.headers.get('cache-control'), 'private, no-store')
assert.equal(ok.headers.get('x-content-type-options'), 'nosniff')
assert.equal(ok.headers.get('referrer-policy'), 'no-referrer')
assert.match(ok.headers.get('content-security-policy') ?? '', /sandbox/)
assert.equal(logged.length, 1)

// HEAD: the headers, without reading the file.
const head = await get(link.downloadUrl, 'HEAD')
assert.equal(head.status, 200)
assert.equal(head.headers.get('content-length'), '3')
assert.equal(reads, 1)
assert.equal((await get(link.downloadUrl, 'POST')).status, 405)

// Another file name in the path does not matter; another token does.
assert.equal((await get(link.downloadUrl.replace(/\/[^/]+$/, '/other.pdf'))).status, 200)
const t = tokenOf(link.downloadUrl)
const flipped = t.slice(0, -2) + (t.at(-2) === 'A' ? 'B' : 'A') + t.at(-1)
assert.equal((await serveAgentDownload(new Request(origin + '/f/x/y'), flipped, deps)).status, 404, 'altered token')
assert.equal((await serveAgentDownload(new Request(origin + '/f/x/y'), 'nonsense', deps)).status, 404)
assert.equal((await serveAgentDownload(new Request(origin + '/f/x/y'), t, { ...deps, key: 'file-confirmation:test' })).status, 404, 'a token under another key')

// Issued to someone else, or to a member who has since left.
assert.equal((await get(issueAgentLink(origin, key, file, 'stranger', now).downloadUrl)).status, 404)
members = new Set()
assert.equal((await get(link.downloadUrl)).status, 404, 'left the group after the link was issued')
members = new Set(['member'])

// Expired.
now += AGENT_LINK_MINUTES * 60_000
const late = await get(link.downloadUrl)
assert.equal(late.status, 410)
assert.match(await late.text(), /Call read_file again/)

// Types a browser would run go out as bytes.
for (const [mimeType, served] of [['text/html', 'application/octet-stream'], ['image/svg+xml', 'application/octet-stream'], ['application/pdf', 'application/pdf'], ['text/plain', 'text/plain']]) {
  const f = { ...file, mimeType }
  const r = await serveAgentDownload(new Request(origin), tokenOf(issueAgentLink(origin, key, f, 'member', now).downloadUrl), { ...deps, find: async () => f })
  assert.equal(r.headers.get('content-type'), served, mimeType)
}

console.log('file download: ok')
