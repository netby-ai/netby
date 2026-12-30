import { db } from '#/db'
import { telegramAlertChats } from '#/db/schema'
import { tg } from './telegram/api'
import { telegramToken } from './telegram/config'

/* Alerts: the server tells its staff in Telegram, through Netby's own
   bot, when something breaks (docs/netby.md, «Alerts»): a refused token
   request, a 500, a crash, a failing loop. Before this, such failures sat
   in the log until a founder ran into them.

   Where they go: Telegram chats a staff member turned on with /alerts
   (telegram_alert_chats), and any chat ids in ALERT_TELEGRAM_CHAT_IDS.
   With neither, or without the bot, nothing is sent.

   What an alert may carry: its kind, a count, and short fields such as
   the client, the address without ids, an error code and the time. Never
   what anyone wrote, a token, a code or an email address: every value is
   cut down to a few safe characters (clean), and a value that looks like
   a token or an address is dropped.

   How often: the first alert of a kind with the same fields goes out at
   once, then for that kind nothing more until its window has passed,
   when one message says how many more there were. A notice (expected
   noise, such as an expired token an agent will refresh) never goes out
   at once: it waits for the hourly summary. At most MAX_PER_HOUR
   messages an hour reach Telegram; the rest are counted and said in the
   next one. A failure to send an alert is logged, never alerted. */

export type AlertLevel = 'error' | 'notice'
export type AlertFields = Record<string, string | number | boolean | null | undefined>

const WINDOW_MS: Record<AlertLevel, number> = { error: 15 * 60_000, notice: 60 * 60_000 }
const MAX_PER_HOUR = 20
const MAX_KEYS = 200

type Entry = { kind: string; fields: Array<[string, string]>; level: AlertLevel; windowStart: number; pending: number; firstPending: number | null }
const entries = new Map<string, Entry>()
let sentTimes: Array<number> = []
let dropped = 0
let timer: ReturnType<typeof setInterval> | null = null

/* A value as an alert may show it: letters, digits and . _ : / - only,
   at most 80 characters. Something that looks like a token (long, or a
   JWT's three parts) or an email address is not shown. */
export function clean(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  const s = String(value)
  if (/@/.test(s)) return '(hidden)'
  if (/^[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}$/.test(s)) return '(token)'
  if (/[A-Za-z0-9_-]{41,}/.test(s)) return '(hidden)'
  const c = s.replace(/[^\w.:/-]+/g, ' ').trim().slice(0, 80)
  return c || null
}

/* An error's detail (safeError's output): spaces kept, the rest as clean. */
export function cleanDetail(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const s = String(value)
    .replace(/\S*@\S*/g, '(hidden)')
    .replace(/[A-Za-z0-9_-]{41,}/g, '(hidden)')
    .replace(/[^\w .:/()-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)
  return s || null
}

/* An address without what identifies anything: the first part, and the
   rest only for paths whose parts are fixed words (/api/auth/…, /oauth/…).
   /f/<token>/<name>, /join/<code>, /groups/<id> keep only their first part. */
const FIXED = new Set(['api', 'oauth', '.well-known', 'mcp', 'sign-in', 'admin', 'docs', 'telegram'])
export function routeOf(pathname: string): string {
  const parts = pathname.split('/').filter(Boolean)
  if (!parts.length) return '/'
  const word = (p: string) => /^[a-z.][a-z0-9_.-]{0,30}$/.test(p) && !/\d{3,}/.test(p)
  const [first, ...rest] = parts
  if (!word(first!)) return '/…'
  if (!FIXED.has(first!)) return rest.length ? `/${first}/…` : `/${first}`
  const kept: Array<string> = [first!]
  for (const p of rest) {
    if (!word(p)) {
      kept.push('…')
      break
    }
    kept.push(p)
  }
  return `/${kept.join('/')}`
}

/* Report something that broke. Cheap and synchronous: sending happens
   later, and nothing here throws. */
export function alert(kind: string, fields: AlertFields = {}, level: AlertLevel = 'error'): void {
  try {
    const list = Object.entries(fields)
      .map(([k, v]) => [k, k === 'detail' ? cleanDetail(v) : clean(v)] as const)
      .filter((p): p is readonly [string, string] => p[1] !== null)
      .map(([k, v]) => [k, v] as [string, string])
    const key = `${level}|${kind}|${list.map(([k, v]) => `${k}=${v}`).join('|')}`
    const now = Date.now()
    let e = entries.get(key)
    if (!e) {
      if (entries.size >= MAX_KEYS) {
        dropped++
        return
      }
      e = { kind, fields: list, level, windowStart: 0, pending: 0, firstPending: null }
      entries.set(key, e)
    }
    if (level === 'error' && now - e.windowStart >= WINDOW_MS.error) {
      e.windowStart = now
      void deliver([lineOf(e, 1, now)])
    } else {
      if (level === 'notice' && !e.windowStart) e.windowStart = now
      e.pending++
      e.firstPending ??= now
    }
    ensureTimer()
  } catch (err) {
    console.error('netby alerts: could not record an alert', (err as Error)?.name)
  }
}

/* The entries whose window has passed with something counted, as one
   message. Exported for the check, which passes its own clock. */
export async function flushAlerts(now = Date.now()): Promise<void> {
  const lines: Array<string> = []
  for (const [key, e] of entries) {
    if (e.pending && now - e.windowStart >= WINDOW_MS[e.level]) {
      lines.push(lineOf(e, e.pending, e.firstPending ?? now, e.level === 'error'))
      e.pending = 0
      e.firstPending = null
      e.windowStart = now
    } else if (!e.pending && now - e.windowStart >= 2 * WINDOW_MS[e.level]) {
      entries.delete(key)
    }
  }
  if (lines.length) await deliver(lines)
  if (!entries.size && timer) {
    clearInterval(timer)
    timer = null
  }
}

function ensureTimer() {
  if (timer) return
  timer = setInterval(() => void flushAlerts().catch(() => {}), 60_000)
  timer.unref?.()
}

const timeZone = () => {
  const z = process.env.ALERT_TIME_ZONE?.trim() || 'UTC'
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: z })
    return z
  } catch {
    return 'UTC'
  }
}
export const timeOf = (t: number) => `${new Intl.DateTimeFormat('en-GB', { timeZone: timeZone(), hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' }).format(t)} ${timeZone()}`

function lineOf(e: Entry, count: number, since: number, more = false): string {
  const head = more ? `${e.kind}: ${count} more since ${timeOf(since)}` : count > 1 ? `${e.kind}: ${count} times since ${timeOf(since)}` : `${e.kind} at ${timeOf(since)}`
  const tail = e.fields.map(([k, v]) => `${k}: ${v}`).join(', ')
  return tail ? `${head}\n${tail}` : head
}

/* ── where alerts go ─────────────────────────────────────────────────── */

let cached: { ids: Array<number>; until: number } | null = null

export function alertChatsChanged() {
  cached = null
}

/* Also where agents' reports go (reports.ts). */
export async function alertChats(): Promise<Array<number>> {
  if (cached && cached.until > Date.now()) return cached.ids
  const fromEnv = (process.env.ALERT_TELEGRAM_CHAT_IDS ?? '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isSafeInteger(n) && n !== 0)
  let fromDb: Array<number> = []
  try {
    fromDb = (await db.select({ chatId: telegramAlertChats.chatId }).from(telegramAlertChats)).map((r) => r.chatId)
  } catch {
    /* The database may be what broke: the env chats still get it. */
  }
  const ids = [...new Set([...fromEnv, ...fromDb])]
  cached = { ids, until: Date.now() + 60_000 }
  return ids
}

async function deliver(lines: Array<string>): Promise<void> {
  try {
    if (!telegramToken()) return
    const now = Date.now()
    sentTimes = sentTimes.filter((t) => now - t < 3_600_000)
    if (sentTimes.length >= MAX_PER_HOUR) {
      dropped += lines.length
      return
    }
    /* Counted before the wait, so alerts that come together all see it. */
    sentTimes.push(now)
    const to = await alertChats()
    if (!to.length) {
      sentTimes.splice(sentTimes.indexOf(now), 1)
      return
    }
    const extra = dropped ? `\n\n${dropped} more alerts were held back by the hourly limit.` : ''
    dropped = 0
    const text = `Netby\n\n${lines.join('\n\n')}${extra}`.slice(0, 4000)
    for (const chatId of to) {
      const r = await tg('sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true } })
      if (!r.ok) console.warn(`netby alerts: not sent ${JSON.stringify({ status: r.status })}`)
    }
  } catch (err) {
    console.error('netby alerts: send failed', (err as Error)?.name)
  }
}

/* For the check: forget everything counted. */
export function resetAlertsForCheck() {
  entries.clear()
  sentTimes = []
  dropped = 0
  cached = null
  if (timer) clearInterval(timer)
  timer = null
}

/* ── crashes ─────────────────────────────────────────────────────────── */

let installed = false

/* An exception or a rejected promise nothing caught. Listening this way
   (the monitor, and a rejection listener only beside the runtime's own)
   does not change whether the process carries on. */
export function installCrashAlerts(): void {
  if (installed) return
  installed = true
  process.on('uncaughtExceptionMonitor', (e) => {
    alert('crash: uncaught exception', { error: (e as Error)?.name ?? 'unknown' })
  })
  process.on('unhandledRejection', (e) => {
    alert('unhandled rejection', { error: (e as Error)?.name ?? typeof e })
  })
}
