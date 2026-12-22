/* Applies pending migrations, without asking anything.
 *
 * `drizzle-kit migrate` is a development tool: when a migration drops a table
 * it waits for a confirmation that never arrives in a build, and the deploy
 * hangs until it times out. drizzle-orm's own migrator is the runtime one —
 * it reads the journal, applies what is missing, and exits.
 *
 * Plain .mjs rather than TypeScript on purpose: this has to run with nothing
 * but production dependencies present, so it cannot need tsx.
 */

import { readFileSync } from 'node:fs'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'

/* Read .env.local ourselves rather than through --env-file-if-exists, which
   needs Node 22.9+. This runs on whatever the deploy host provides, and this
   build has already broken twice on a version assumption. */
function localEnv(name) {
  try {
    const line = readFileSync('.env.local', 'utf8')
      .split('\n')
      .find((l) => l.startsWith(`${name}=`))
    return line?.slice(name.length + 1).trim().replace(/^["']|["']$/g, '')
  } catch {
    return undefined
  }
}

const url = process.env.DATABASE_URL ?? localEnv('DATABASE_URL')
if (!url) {
  console.error('DATABASE_URL is not set')
  process.exit(1)
}

/* drizzle wraps what Postgres or the network said in `cause` and keeps only
   "Failed query: <sql>" as its own message, which names no reason. A refused
   connection is an AggregateError whose own message is empty, with the
   reasons in `errors`. Print all of it. */
function describe(error) {
  if (!(error instanceof Error)) return String(error)
  const parts = [error.message || error.code || error.name]
  if (error.code && error.message) parts.push(`(${error.code})`)
  for (const inner of error.errors ?? []) parts.push(`\n  ${describe(inner)}`)
  if (error.cause) parts.push(`\n  caused by: ${describe(error.cause)}`)
  return parts.join(' ')
}

/* The build can run while Render is restarting the database — a blueprint
   sync or a plan change does that, and the merge that triggers the build is
   the same one that triggers the sync. Wait for it to take a connection
   before migrating, rather than failing the deploy on the first try. */
const ATTEMPTS = 6
const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 10_000 })

async function waitForDatabase() {
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query('select 1')
      return
    } catch (error) {
      if (attempt === ATTEMPTS) throw error
      const delay = 5_000 * attempt
      console.warn(`database not reachable (${describe(error)}), retrying in ${delay / 1000}s`)
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

try {
  const started = Date.now()
  await waitForDatabase()
  await migrate(drizzle(pool), { migrationsFolder: 'drizzle' })
  console.log(`migrations up to date in ${Date.now() - started}ms`)
} catch (error) {
  console.error('migration failed:', describe(error))
  process.exitCode = 1
} finally {
  await pool.end()
}
