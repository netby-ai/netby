import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { db } from '#/db'

/* Server only: writes one account carried over from Clerk into Netby's own
   tables. It carried the accounts over when Netby left Clerk (December
   2026, with a script since removed); the check script still uses it.
   The id stays Clerk's (user_...), so every Netby table that names the
   person keeps working. Idempotent: running it twice changes nothing.

   - googleId: the Google account's subject (Clerk's provider_user_id),
     so «Continue with Google» finds the same account.
   - passwordDigest: Clerk's bcrypt digest, kept as it is; the password
     still works (server.ts verifies with bcrypt).
   Every account can also sign in with a code sent to its address. */

export interface CarriedAccount {
  id: string
  email: string
  name: string
  emailVerified: boolean
  googleId?: string | null
  passwordDigest?: string | null
  staff?: boolean
  createdAt?: Date
}

const rowId = () => randomBytes(16).toString('hex')

export async function importAccount(a: CarriedAccount): Promise<'created' | 'kept' | 'address taken'> {
  if (!/^user_[A-Za-z0-9]+$/.test(a.id)) throw new Error(`not a Clerk user id: ${a.id}`)
  if (a.passwordDigest && !/^\$2[aby]\$\d{2}\$/.test(a.passwordDigest)) throw new Error(`${a.id}: the password digest is not bcrypt`)
  const created = a.createdAt ?? new Date()
  const res = await db.execute(sql`
    insert into auth_users (id, name, email, email_verified, staff, created_at, updated_at)
    values (${a.id}, ${a.name}, ${a.email.toLowerCase()}, ${a.emailVerified}, ${a.staff === true}, ${created}, now())
    on conflict do nothing`)
  const inserted = (res.rowCount ?? 0) > 0
  /* An account made here with the same address before the import ran
     (someone signed in on the new site first): left for a person to
     decide, since its id is not the one Netby's tables use. */
  if (!inserted) {
    const same = await db.execute(sql`select 1 from auth_users where id = ${a.id}`)
    if ((same.rowCount ?? 0) === 0) return 'address taken'
  }
  if (a.googleId) {
    await db.execute(sql`
      insert into auth_accounts (id, account_id, provider_id, user_id, created_at, updated_at)
      select ${rowId()}, ${a.googleId}, 'google', ${a.id}, now(), now()
      where not exists (select 1 from auth_accounts where provider_id = 'google' and account_id = ${a.googleId})`)
  }
  if (a.passwordDigest) {
    await db.execute(sql`
      insert into auth_accounts (id, account_id, provider_id, user_id, password, created_at, updated_at)
      select ${rowId()}, ${a.id}, 'credential', ${a.id}, ${a.passwordDigest}, now(), now()
      where not exists (select 1 from auth_accounts where provider_id = 'credential' and user_id = ${a.id})`)
  }
  return inserted ? 'created' : 'kept'
}
