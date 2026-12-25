import { inArray } from 'drizzle-orm'
import { db } from '#/db'
import { authUsers } from '#/db/schema'

/* Server only: called from a server function's handler
   (src/lib/netby/admin.ts) and the Telegram link page, never exported from
   a file a component imports. «Name · address» for each account id. */
export async function userNames(ids: Array<string | null>) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))]
  const names = new Map<string, string>()
  if (wanted.length === 0) return names
  const rows = await db
    .select({ id: authUsers.id, name: authUsers.name, email: authUsers.email })
    .from(authUsers)
    .where(inArray(authUsers.id, wanted))
    .catch(() => [])
  for (const u of rows) names.set(u.id, u.email ? (u.name ? `${u.name} · ${u.email}` : u.email) : u.name || u.id)
  return names
}
