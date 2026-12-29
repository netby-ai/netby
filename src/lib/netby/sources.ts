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

/* The front page opened with no mark, by a browser that has none: its
   own mark, so /admin can set the marks against everyone else who came
   to the site (2026-12-28). */
export const DIRECT = 'direct'

/* The page request a mark is taken from: a page a person's browser opens
   (not /api, /mcp, a file or a server function, and not a crawler),
   with ?from= on it, from a browser that has no mark yet; or the front page itself shown (200,
   so not someone signed in, who is sent to /groups) with no ?from=, which
   is marked «direct». */
/* A program that loads pages, not a person in a browser: search and AI
   crawlers, link previews, uptime checks, scripts. They keep no cookie, so
   each load would count as a new browser (2026-12-29). A request with no
   User-Agent is one too. In-app browsers (Instagram, Telegram) send a
   browser's own and still count. */
const NOT_A_PERSON = /^node\b|(?<!cu)bot\b|bot\/|crawl|spider|slurp|scrap|preview|fetch|monitor|uptime|pingdom|lighthouse|headless|facebookexternalhit|facebookcatalog|whatsapp\/|embedly|python|curl\/|wget|go-http|axios|undici|okhttp|java\/|libwww|httpclient/i

export function isPerson(request: Request): boolean {
  const ua = request.headers.get('user-agent')?.trim()
  return !!ua && !NOT_A_PERSON.test(ua)
}

export function markToSet(request: Request, status = 200): string | null {
  if (request.method !== 'GET') return null
  if (!(request.headers.get('accept') ?? '').includes('text/html')) return null
  if (!isPerson(request)) return null
  const url = new URL(request.url)
  if (/^\/(?:api|mcp|oauth|files|f|telegram|_serverFn|\.well-known)(?:\/|$)/.test(url.pathname)) return null
  if (cookieMark(request.headers.get('cookie'))) return null
  const mark = markOf(url.searchParams.get('from'))
  if (mark) return mark
  return url.pathname === '/' && !url.searchParams.has('from') && status === 200 ? DIRECT : null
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

/* ── /admin: every day ───────────────────────────────────────────────
   The last 14 days (UTC), one row each: browsers that arrived, per mark
   («direct» for the front page with no mark); accounts made; people who
   made or joined their first group (My agents does not count); people
   whose agent wrote their first message in a group; joins
   through someone's invite link; invite page opens. Counted from the
   delivery records, never from what anyone wrote. */
export type DayRow = {
  day: string
  arrived: Record<string, number>
  accounts: number
  firstGroup: number
  firstMessage: number
  linkJoins: number
  inviteOpens: number
}

export const FUNNEL_DAYS = 14

export async function funnelOf(days = FUNNEL_DAYS): Promise<Array<DayRow>> {
  const r = await db.execute(sql`
    with d as (select generate_series(current_date - ${days - 1}::int, current_date, interval '1 day')::date as day),
    shared as (select m.* from members m join groups g on g.id = m.group_id and g.personal_of is null),
    first_join as (select user_id, min(joined_at)::date as day from shared group by user_id),
    first_msg as (
      select p.author_id, min(p.created_at)::date as day from posts p
      join groups g on g.id = p.group_id and g.personal_of is null
      where p.kind = 'message' group by p.author_id)
    select to_char(d.day, 'YYYY-MM-DD') as day,
      coalesce((select json_object_agg(v.source, v.visits) from source_visits v where v.day = d.day), '{}'::json) as arrived,
      (select count(*) from auth_users u where u.created_at::date = d.day)::int as accounts,
      (select count(*) from first_join f where f.day = d.day)::int as first_group,
      (select count(*) from first_msg f where f.day = d.day)::int as first_message,
      (select count(*) from shared s where s.invited_by is not null and s.joined_at::date = d.day)::int as link_joins,
      coalesce((select sum(o.opens) from invite_opens o where o.day = d.day), 0)::int as invite_opens
    from d order by d.day desc`)
  return (r.rows as Array<{ day: string; arrived: Record<string, number>; accounts: number; first_group: number; first_message: number; link_joins: number; invite_opens: number }>).map((x) => ({
    day: x.day,
    arrived: x.arrived ?? {},
    accounts: x.accounts,
    firstGroup: x.first_group,
    firstMessage: x.first_message,
    linkJoins: x.link_joins,
    inviteOpens: x.invite_opens,
  }))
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
