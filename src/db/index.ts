import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'

import * as schema from './schema'

export type Db = ReturnType<typeof drizzle<typeof schema>>

let instance: Db | null = null

/* Built on first query rather than at import.

   Reading DATABASE_URL at module scope means anything that imports this file
   before the environment is loaded — an ESM entry point, a script, a test —
   silently gets a client with no connection, which surfaces much later as
   "Cannot read properties of undefined (reading 'query')" from inside
   Drizzle. Deferring makes a missing variable say so, at the point of use. */
function getDb(): Db {
  if (instance) return instance

  const url = process.env.DATABASE_URL
  if (!url) {
    throw new Error(
      'DATABASE_URL is not set — add it to .env.local (scripts: run with `tsx --env-file=.env.local`).',
    )
  }

  /* A connection sitting idle in the pool can be closed by the server
     (Postgres restarted, a failover, maintenance). pg reports that as an
     'error' event on the pool, and an event nobody listens to is thrown:
     the process exits (a worker did, 10 December 2026). The pool has
     already dropped that connection and opens a new one on the next
     query, so the error is only logged. */
  const pool = new pg.Pool({ connectionString: url })
  pool.on('error', (e) => {
    console.error(`[db] idle connection closed: ${e.message}`)
  })
  instance = drizzle({ client: pool, schema })
  return instance
}

export const db = new Proxy({} as Db, {
  get: (_target, prop, receiver) => Reflect.get(getDb(), prop, receiver),
  has: (_target, prop) => prop in getDb(),
})
