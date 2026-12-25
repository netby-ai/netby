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

/* And the server's files keep better-auth's OAuth request state in one
   module: the code that attaches the agent's request to a Google sign-in
   (addOAuthServerContext, in the OAuth provider) and the code that saves
   it with that sign-in (generateState, in better-auth) must share it. When
   better-auth went into one bundle and its plugins into another, each had
   its own copy, and after Google the person landed on their groups instead
   of going back to the agent (vite.config.ts). */
const serverDir = resolve(import.meta.dirname, '..', '.output', 'server')
const adds = []
const saves = []
function walk(d) {
  for (const entry of readdirSync(d, { withFileTypes: true })) {
    const path = join(d, entry.name)
    if (entry.isDirectory()) walk(path)
    else if (entry.name.endsWith('.mjs')) {
      const text = readFileSync(path, 'utf8')
      if (text.includes('addOAuthServerContext = async')) adds.push(path)
      if (text.includes('pendingServerContext')) saves.push(path)
    }
  }
}
walk(serverDir)
if (adds.length !== 1 || saves.length !== 1 || adds[0] !== saves[0]) {
  console.error(`better-auth's OAuth request state is split across server files:\nattached in ${adds.join(', ') || 'none'}\nsaved in ${saves.join(', ') || 'none'}`)
  process.exit(1)
}
console.log('server bundle: one copy of better-auth')
