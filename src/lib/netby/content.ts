import { and, eq, inArray, isNull, notLike, or, sql, type SQL } from 'drizzle-orm'
import { db } from '#/db'
import { netbyFiles, netbyGroupPurges, netbyGroups, netbyPosts } from '#/db/schema'
import { looksSealed, open, openBytes, seal, sealBytes } from '#/lib/seal'
import { sealKey } from './config'
import { TELEGRAM_CLIENT } from './telegram/config'
import { AGENT_LINK_MINUTES } from './file-download'
import { safeError } from './log'
import { fileKey, fileStore } from './storage'

/* What members wrote and sent, and how long it is kept. docs/netby.md,
   «What is kept».

   - A message's text (and a first-version post's content) is sealed with
     the server's key (SEAL_KEY) before it is written, and so is every
     file's bytes in the store. This protects a copy of the database or
     the bucket; the server itself holds the key and opens them to give
     them to the members' agents. It is not end-to-end encryption.
   - The text is deleted once every member it was for has received it in
     every app they use (READ_AT below), and in any case 30 days after it
     was sent. A file's bytes, its name and its hash are deleted once every
     member it was for has downloaded it (by the agent's link or the
     confirmation page), 15 minutes after the last download so a link in
     use still works, and in any case 30 days after it was sent.
   - What stays: who wrote it, to whom (the inbox rows), when, when each
     member read it, when it was delivered, its size, and a file's type
     and size.

   sweepContent runs this every minute in the delivery loop, and does the
   same to what was written before this existed. read_inbox and
   leave_group run the delivery rule at once for what they touch. */

export const KEEP_DAYS = 30
const FILE_GRACE_MS = AGENT_LINK_MINUTES * 60_000

/* The kinds whose body is what a member wrote. The others (joined, left,
   named, renamed, recoded) hold only names, which the group shows anyway. */
export const CONTENT_KINDS = ['message', 'input', 'proposal', 'approval', 'plan'] as const
const isContentKind = (kind: string) => (CONTENT_KINDS as ReadonlyArray<string>).includes(kind)

const textKey = () => `message:${sealKey()}`
const bytesKey = () => `file:${sealKey()}`

export const sealContent = (content: unknown) => ({ sealed: seal(textKey(), JSON.stringify(content)) })

export const textSize = (text: string) => Buffer.byteLength(text, 'utf8')

/* Why a post's content is not there: delivered to everyone and deleted,
   deleted after 30 days, or not openable (SEAL_KEY changed). */
export type Gone = 'delivered' | 'expired' | 'unreadable'

export function contentOf(p: { kind: string; body: unknown; deliveredAt: Date | null; contentDeletedAt: Date | null }): { content: unknown } | { gone: Gone } {
  if (!isContentKind(p.kind)) return { content: p.body }
  if (p.contentDeletedAt) return { gone: p.deliveredAt ? 'delivered' : 'expired' }
  const sealed = (p.body as { sealed?: unknown } | null)?.sealed
  if (typeof sealed !== 'string') return { content: p.body }
  try {
    return { content: JSON.parse(open(textKey(), sealed)) }
  } catch {
    console.error('netby content: a sealed post could not be opened')
    return { gone: 'unreadable' }
  }
}

export const GONE_NOTE: Record<Gone, string> = {
  delivered: 'Netby deleted this text after every member it was for had read it.',
  expired: 'Netby deleted this text 30 days after it was sent.',
  unreadable: 'This text can no longer be read on the server.',
}

export const sealFile = (bytes: Uint8Array) => sealBytes(bytesKey(), bytes)

/* A file's name is what someone wrote too: sealed in its row like a
   message. A name stored before this (no `n1.` prefix) reads as it is. */
const NAME_PREFIX = 'n1.'
export const sealName = (name: string) => NAME_PREFIX + seal(bytesKey(), name)
export function openName(stored: string): string {
  if (!stored.startsWith(NAME_PREFIX)) return stored
  try {
    return open(bytesKey(), stored.slice(NAME_PREFIX.length))
  } catch {
    return 'file'
  }
}

/* A file's bytes as sent. `sealed` is the row's flag; a row not yet
   flagged may already hold sealed bytes (the sweep writes them first). */
export function openFile(bytes: Uint8Array, sealed: boolean): Buffer {
  if (sealed) return openBytes(bytesKey(), bytes)
  if (looksSealed(bytes)) {
    try {
      return openBytes(bytesKey(), bytes)
    } catch {
      /* A plain file that happens to start like a sealed one. */
    }
  }
  return Buffer.from(bytes)
}

/* A recipient's inbox row counts as received once every app they use
   with Netby has it, so one app does not take a message away from
   another (2026-12-22). The apps a person uses are:

   - each app with a live subscription to inbox.received (its OAuth
     client id), since it will be woken and come for the message;
   - Telegram, when they have a Telegram account (telegram/), since every
     message is sent there;
   - an app that subscribed before client ids were kept (a live
     subscription with no client id): any agent's read stands for it;
   - each app the person used in the last 30 days (`apps`), an app that
     reads only when asked included (2026-12-31): before, the first read
     by any such app counted for all of them, so ChatGPT's read could
     delete a message before the same person's Claude had seen it.

   With none of these (someone who uses only the browser), the first read
   counts. A row read before reads were kept per app (inbox.read_at)
   counts as read. Its time is the last read. What nobody fetches is
   deleted after 30 days in any case (forgetExpired). My agents has its
   own rule, READ_BY_OWN_APPS below. A read never deletes anything
   itself: sweepContent, every minute, does (forgetDelivered). */
const LIVE = sql`s.user_id = i.user_id and s.refresh_before > now()`
const READ_BY_OTHERS = sql`coalesce(i.read_at, (
  select case
    when exists (
      select 1 from apps a where a.user_id = i.user_id and a.last_seen_at > now() - ${`${KEEP_DAYS} days`}::interval
        and not exists (select 1 from inbox_reads r where r.seq = i.seq and r.client_id = a.client_id))
      then null
    when exists (
      select 1 from subscriptions s where ${LIVE} and s.client_id is not null
        and not exists (select 1 from inbox_reads r where r.seq = i.seq and r.client_id = s.client_id))
      then null
    when exists (select 1 from telegram_accounts t where t.user_id = i.user_id)
      and not exists (select 1 from inbox_reads r where r.seq = i.seq and r.client_id = ${TELEGRAM_CLIENT})
      then null
    when exists (select 1 from subscriptions s where ${LIVE} and s.client_id is null)
      and not exists (select 1 from inbox_reads r where r.seq = i.seq and r.client_id <> ${TELEGRAM_CLIENT})
      then null
    else (select max(r.read_at) from inbox_reads r where r.seq = i.seq)
  end))`

/* In My agents (store.ts) the reader is the writer's own other apps, so
   the row waits for every app the person used in the last 30 days
   (`apps`, written as tokens are accepted), each app with a live
   subscription, and Telegram when they have it. The app that wrote it
   has it already: its read is marked when it is posted. An app that only
   reads when asked counts here too, since it is the point of the space
   that Claude sees what dots or Telegram put there. */
const READ_BY_OWN_APPS = sql`(
  select case
    when exists (
      select 1 from apps a where a.user_id = i.user_id and a.last_seen_at > now() - ${`${KEEP_DAYS} days`}::interval
        and not exists (select 1 from inbox_reads r where r.seq = i.seq and r.client_id = a.client_id))
      then null
    when exists (
      select 1 from subscriptions s where ${LIVE} and s.client_id is not null
        and not exists (select 1 from inbox_reads r where r.seq = i.seq and r.client_id = s.client_id))
      then null
    when exists (select 1 from telegram_accounts t where t.user_id = i.user_id)
      and not exists (select 1 from inbox_reads r where r.seq = i.seq and r.client_id = ${TELEGRAM_CLIENT})
      then null
    else (select max(r.read_at) from inbox_reads r where r.seq = i.seq)
  end)`
const READ_AT = sql`(case when exists (select 1 from groups g where g.id = i.group_id and g.personal_of is not null) then ${READ_BY_OWN_APPS} else ${READ_BY_OTHERS} end)`
const KINDS = sql.join(CONTENT_KINDS.map((k) => sql`${k}`), sql`, `)

/* Deletes the content of posts every recipient has read: all of them, or
   only those of some posts or one group. Returns how many. */
export async function forgetDelivered(scope: { postIds?: Array<string>; groupId?: string } = {}): Promise<number> {
  if (scope.postIds && !scope.postIds.length) return 0
  const narrow: Array<SQL> = []
  if (scope.postIds) narrow.push(sql`and p.id in (${sql.join(scope.postIds.map((id) => sql`${id}::uuid`), sql`, `)})`)
  if (scope.groupId) narrow.push(sql`and p.group_id = ${scope.groupId}::uuid`)
  const done = await db.execute(sql`
    update posts p set
      body = '{}'::jsonb,
      content_deleted_at = now(),
      delivered_at = coalesce((select max(${READ_AT}) from inbox i where i.post_id = p.id), p.created_at)
    where p.kind in (${KINDS}) and p.content_deleted_at is null ${sql.join(narrow, sql` `)}
      and not exists (select 1 from inbox i where i.post_id = p.id and ${READ_AT} is null)`)
  return done.rowCount ?? 0
}

/* Deletes the content of posts sent more than 30 days ago that someone
   never read. */
export async function forgetExpired(): Promise<number> {
  const done = await db.execute(sql`
    update posts set body = '{}'::jsonb, content_deleted_at = now()
    where kind in (${KINDS}) and content_deleted_at is null
      and created_at < now() - ${`${KEEP_DAYS} days`}::interval`)
  return done.rowCount ?? 0
}

/* Deletes the bytes of files every recipient has downloaded, once the
   message they came with has reached every app it was for (its text
   deleted, forgetDelivered), 15 minutes after the later of the two; or
   sent more than 30 days ago. Downloads count per person, so the
   message's delivery, which counts per app, keeps the file for another
   app of the same person that has not read it yet (2026-12-31). The row
   stays, with its type and size; the name and the hash go. Returns how
   many. */
export async function forgetFiles(limit = 100): Promise<number> {
  const due = await db.execute<{ id: string; group_id: string }>(sql`
    select f.id, f.group_id from files f
    where f.deleted_at is null and (
      f.created_at < now() - ${`${KEEP_DAYS} days`}::interval
      or (
        not exists (
          select 1 from inbox i where i.post_id = f.post_id
            and not exists (select 1 from file_downloads d where d.file_id = f.id and d.user_id = i.user_id))
        and exists (select 1 from posts p where p.id = f.post_id and p.content_deleted_at is not null
          and p.content_deleted_at < now() - ${`${FILE_GRACE_MS} milliseconds`}::interval)
        and coalesce((select max(d.downloaded_at) from file_downloads d where d.file_id = f.id), f.created_at)
          < now() - ${`${FILE_GRACE_MS} milliseconds`}::interval))
    limit ${limit}`)
  const store = fileStore()
  let n = 0
  for (const f of due.rows) {
    /* Without a store there are no bytes here to delete (the variables
       were taken away); the row is marked all the same. */
    if (store) await store.remove(fileKey(f.group_id, f.id))
    await db.update(netbyFiles).set({ deletedAt: new Date(), name: '', sha256: '' }).where(and(eq(netbyFiles.id, f.id), isNull(netbyFiles.deletedAt)))
    n++
  }
  return n
}

/* Seals what was stored before sealing existed (or by a process of the
   previous version during a deploy). */
export async function sealLegacy(limit = 200): Promise<{ posts: number; files: number }> {
  const plain = await db
    .select({ id: netbyPosts.id, body: netbyPosts.body })
    .from(netbyPosts)
    .where(and(inArray(netbyPosts.kind, [...CONTENT_KINDS]), isNull(netbyPosts.contentDeletedAt), sql`not (${netbyPosts.body} ? 'sealed')`))
    .limit(limit)
  for (const p of plain) {
    const text = (p.body as { text?: unknown }).text
    await db
      .update(netbyPosts)
      .set({ body: sealContent(p.body), ...(typeof text === 'string' ? { size: textSize(text) } : {}) })
      .where(and(eq(netbyPosts.id, p.id), sql`not (${netbyPosts.body} ? 'sealed')`))
  }
  const store = fileStore()
  if (!store) return { posts: plain.length, files: 0 }
  const files = await db
    .select({ id: netbyFiles.id, groupId: netbyFiles.groupId, name: netbyFiles.name, sealed: netbyFiles.sealed })
    .from(netbyFiles)
    .where(and(or(eq(netbyFiles.sealed, false), notLike(netbyFiles.name, `${NAME_PREFIX}%`)), isNull(netbyFiles.deletedAt)))
    .limit(20)
  let sealedFiles = 0
  for (const f of files) {
    if (f.sealed) {
      await db.update(netbyFiles).set({ name: sealName(f.name) }).where(and(eq(netbyFiles.id, f.id), notLike(netbyFiles.name, `${NAME_PREFIX}%`)))
      sealedFiles++
      continue
    }
    const key = fileKey(f.groupId, f.id)
    let bytes: Buffer
    try {
      bytes = await store.get(key)
    } catch (e) {
      /* No bytes to seal (gone from the store): the file is as good as
         deleted, so the row says so. Any other failure is tried again on
         the next sweep. */
      if (isMissing(e)) await db.update(netbyFiles).set({ deletedAt: new Date(), name: '', sha256: '' }).where(eq(netbyFiles.id, f.id))
      else console.error('netby content: sealing a file:', safeError(e))
      continue
    }
    await db.transaction(async (tx) => {
      const [group] = await tx.select({ id: netbyGroups.id }).from(netbyGroups).where(eq(netbyGroups.id, f.groupId)).for('update')
      if (!group) return
      const [current] = await tx.select().from(netbyFiles).where(and(eq(netbyFiles.id, f.id), isNull(netbyFiles.deletedAt)))
      if (!current || current.sealed) return
      if (!looksSealed(bytes)) await store.put(key, sealFile(bytes), 'application/octet-stream')
      await tx.update(netbyFiles).set({ sealed: true, name: f.name.startsWith(NAME_PREFIX) ? f.name : sealName(f.name) }).where(eq(netbyFiles.id, f.id))
      sealedFiles++
    })
  }
  return { posts: plain.length, files: sealedFiles }
}

const isMissing = (e: unknown) => {
  const err = e as { name?: string; Code?: string; code?: string; $metadata?: { httpStatusCode?: number } }
  return err?.name === 'NoSuchKey' || err?.Code === 'NoSuchKey' || err?.code === 'ENOENT' || err?.$metadata?.httpStatusCode === 404
}

/* Group deletion revokes access and removes the DB rows in one transaction.
   File cleanup is durable and retried by the worker independently of that
   transaction; never drop the job if storage is unavailable. */
export async function purgeDeletedGroups(limit = 20): Promise<number> {
  const storage = fileStore()
  if (!storage) return 0
  const jobs = await db.select().from(netbyGroupPurges).orderBy(netbyGroupPurges.createdAt).limit(limit)
  let removed = 0
  for (const job of jobs) {
    try {
      await storage.removeGroup(job.groupId)
      await db.delete(netbyGroupPurges).where(eq(netbyGroupPurges.groupId, job.groupId))
      removed++
    } catch (e) {
      console.error('netby content: deleting group files:', safeError(e))
    }
  }
  return removed
}

/* All of the above, once. Counts only in the log, never content. */
export async function sweepContent(log: (m: string) => void = (m) => console.log(m)): Promise<void> {
  /* Each step on its own: one that fails does not hold up the others. */
  const step = async <T,>(name: string, fn: () => Promise<T>, none: T): Promise<T> => {
    try {
      return await fn()
    } catch (e) {
      log(`netby content: ${name} failed: ${safeError(e)}`)
      return none
    }
  }
  const sealed = await step('sealing', sealLegacy, { posts: 0, files: 0 })
  const delivered = await step('deleting delivered', forgetDelivered, 0)
  const expired = await step('deleting after 30 days', forgetExpired, 0)
  const files = await step('deleting files', forgetFiles, 0)
  const purgedGroups = await step('deleting group files', purgeDeletedGroups, 0)
  if (sealed.posts || sealed.files || delivered || expired || files || purgedGroups)
    log(`netby content: ${JSON.stringify({ sealedPosts: sealed.posts, sealedFiles: sealed.files, deletedDelivered: delivered, deletedAfter30Days: expired, deletedFiles: files, purgedGroups })}`)
}

/* Whether a member's download marks a file delivered to them. */
export async function recordDownload(fileId: string, userId: string): Promise<void> {
  await db.execute(sql`insert into file_downloads (file_id, user_id) values (${fileId}::uuid, ${userId}) on conflict do nothing`)
}
