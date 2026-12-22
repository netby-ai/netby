/* After `npm run build`: the browser's files hold no server code. A
   server-only module that slips into the client (drizzle, the Postgres
   driver) throws on load, since the browser has no Buffer, and then no
   button on the page works (docs/netby.md, «The signed-in pages»). */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const dir = resolve(import.meta.dirname, '..', '.output', 'public', 'assets')
const SERVER_ONLY = ['drizzle:', 'pg-native', 'postgres://', '@aws-sdk', 'node:crypto']
const found = []
for (const name of readdirSync(dir).filter((n) => n.endsWith('.js'))) {
  const text = readFileSync(join(dir, name), 'utf8')
  for (const mark of SERVER_ONLY) if (text.includes(mark)) found.push(`${name}: ${mark}`)
}
if (found.length) {
  console.error('Server code in the client bundle:\n' + found.join('\n'))
  process.exit(1)
}
console.log('client bundle: no server code')
