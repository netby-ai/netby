import { sql } from 'drizzle-orm'
import { db } from '#/db'
import { safeError } from './log'

/* Where new people come from (docs/netby.md, «Where people come from»). A
   link Netby shares somewhere carries a mark: netby.ai/?from=instagram.

   - The first page opened with a mark sets the cookie `netby_from` for 30
     days, unless the browser already has one: the first place counts.
     That page is counted once in source_visits (mark, day, number).
   - An account made in that browser while the cookie lasts keeps the mark
     (auth_users.came_from, set in server.ts of src/lib/auth).
   - /admin counts, per mark, the browsers that arrived, the accounts made
     and how many of them are in a group (admin.ts).

   The cookie holds only the mark. Nothing here keeps an address, a browser
   or who opened the page. */

export const SOURCE_COOKIE = 'netby_from'
const MAX_AGE = 30 * 24 * 60 * 60
/* A mark is a short word: lowercase letters, digits, - and _. Anything
   else is ignored, so a link cannot put odd text into the cookie or /admin. */
const MARK = /^[a-z0-9][a-z0-9_-]{0,31}$/

export function markOf(value: string | null | undefined): string | null {
  const v = value?.trim().toLowerCase()
  return v && MARK.test(v) ? v : null
}

/* The mark in a request's cookies, if it is a valid one. */
export function cookieMark(cookie: string | null | undefined): string | null {
  if (!cookie) return null
  for (const part of cookie.split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === SOURCE_COOKIE) return markOf(decodeURIComponent(v.join('=')))
  }
  return null
}

/* The page request a mark is taken from: a page the browser opens (not
   /api, /mcp, a file or a server function), with ?from= on it, from a
   browser that has no mark yet. */
export function markToSet(request: Request): string | null {
  if (request.method !== 'GET') return null
  if (!(request.headers.get('accept') ?? '').includes('text/html')) return null
  const url = new URL(request.url)
  if (/^\/(?:api|mcp|oauth|files|f|telegram|_serverFn|\.well-known)(?:\/|$)/.test(url.pathname)) return null
  const mark = markOf(url.searchParams.get('from'))
  if (!mark || cookieMark(request.headers.get('cookie'))) return null
  return mark
}

export function sourceCookie(mark: string, opts: { secure: boolean; domain: string | null }): string {
  return [`${SOURCE_COOKIE}=${mark}`, 'Path=/', `Max-Age=${MAX_AGE}`, 'SameSite=Lax', 'HttpOnly', ...(opts.secure ? ['Secure'] : []), ...(opts.domain ? [`Domain=${opts.domain}`] : [])].join('; ')
}

/* One more browser arrived with this mark today. A failure is logged and
   the page still opens. */
export async function countVisit(mark: string): Promise<void> {
  try {
    await db.execute(sql`insert into source_visits (source, day, visits) values (${mark}, current_date, 1) on conflict (source, day) do update set visits = source_visits.visits + 1`)
  } catch (e) {
    console.error('netby source visit:', safeError(e))
  }
}

/* ── /admin ──────────────────────────────────────────────────────────
   Per mark: browsers that arrived, accounts made, and of those how many
   are in a group of people (made one or joined one; My agents does not
   count), over 7 days, 30 days and all time. People with no mark are
   counted too, under null, so the marks can be compared with the rest. */
export type SourceRow = {
  source: string | null
  visits: { week: number; month: number; all: number }
  signups: { week: number; month: number; all: number }
  inGroup: number
}

export async function sourcesOf(): Promise<Array<SourceRow>> {
  const [visits, signups] = await Promise.all([
    db.execute(sql`
      select source,
        coalesce(sum(visits) filter (where day > current_date - 7), 0)::int as week,
        coalesce(sum(visits) filter (where day > current_date - 30), 0)::int as month,
        coalesce(sum(visits), 0)::int as all
      from source_visits group by source`),
    db.execute(sql`
      select u.came_from as source,
        count(*) filter (where u.created_at > now() - interval '7 days')::int as week,
        count(*) filter (where u.created_at > now() - interval '30 days')::int as month,
        count(*)::int as all,
        count(*) filter (where exists (
          select 1 from members m join groups g on g.id = m.group_id
          where m.user_id = u.id and g.personal_of is null))::int as in_group
      from auth_users u group by u.came_from`),
  ])
  const rows = new Map<string | null, SourceRow>()
  const row = (source: string | null) => {
    let r = rows.get(source)
    if (!r) rows.set(source, (r = { source, visits: { week: 0, month: 0, all: 0 }, signups: { week: 0, month: 0, all: 0 }, inGroup: 0 }))
    return r
  }
  for (const v of visits.rows as Array<{ source: string; week: number; month: number; all: number }>) row(v.source).visits = { week: v.week, month: v.month, all: v.all }
  for (const s of signups.rows as Array<{ source: string | null; week: number; month: number; all: number; in_group: number }>) {
    const r = row(s.source)
    r.signups = { week: s.week, month: s.month, all: s.all }
    r.inGroup = s.in_group
  }
  /* Marks first, by accounts in the last 30 days, then visits; no mark last. */
  return [...rows.values()].sort((a, b) => (a.source === null ? 1 : b.source === null ? -1 : b.signups.month - a.signups.month || b.visits.month - a.visits.month || a.source.localeCompare(b.source)))
}
