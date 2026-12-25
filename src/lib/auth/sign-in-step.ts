import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { and, eq, isNotNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '#/db'
import { authAccounts, authUsers } from '#/db/schema'

/* The sign-in page's first step, as Clerk's was: the person types their
   address, and the page asks for a password only if that account has one;
   otherwise it emails a code. This says whether an address has a
   password, so each caller gets a few dozen looks a minute. */
const WINDOW_MS = 60_000
const LOOKS_PER_WINDOW = 30
const looks = new Map<string, { count: number; until: number }>()

function caller(): string {
  const h = new Headers(getRequestHeaders() as HeadersInit)
  return h.get('true-client-ip') ?? h.get('cf-connecting-ip') ?? h.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'
}

function allowed(who: string): boolean {
  const now = Date.now()
  if (looks.size > 10_000) looks.clear()
  const seen = looks.get(who)
  if (!seen || seen.until < now) {
    looks.set(who, { count: 1, until: now + WINDOW_MS })
    return true
  }
  seen.count++
  return seen.count <= LOOKS_PER_WINDOW
}

export const signInStep = createServerFn({ method: 'POST' })
  .inputValidator((input: unknown) => z.object({ email: z.string().max(320).transform((e) => e.trim().toLowerCase()) }).parse(input))
  .handler(async ({ data }): Promise<{ password: boolean } | { tooMany: true }> => {
    if (!allowed(caller())) return { tooMany: true }
    if (!data.email.includes('@')) return { password: false }
    const rows = await db
      .select({ id: authAccounts.id })
      .from(authAccounts)
      .innerJoin(authUsers, eq(authUsers.id, authAccounts.userId))
      .where(and(eq(sql`lower(${authUsers.email})`, data.email), eq(authAccounts.providerId, 'credential'), isNotNull(authAccounts.password)))
      .limit(1)
    return { password: rows.length > 0 }
  })
