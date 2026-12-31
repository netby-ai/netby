import { and, eq, inArray, isNull, notLike, or, sql } from 'drizzle-orm'
import { db } from '#/db'
import { netbyFiles, netbyGroupPurges, netbyGroups, netbyPosts } from '#/db/schema'
import { looksSealed, open, openBytes, seal, sealBytes } from '#/lib/seal'
import { sealKey } from './config'
import { safeError } from './log'
import { fileKey, fileStore } from './storage'

/* What members wrote and sent, and how long it is kept. docs/netby.md,
   «What is kept».

   - A message's text (and a first-version post's content) is sealed with
     the server's key (SEAL_KEY) before it is written, and so is every
     file's bytes in the store. This protects a copy of the database or
     the bucket; the server itself holds the key and opens them to give
     them to the members' agents. It is not end-to-end encryption.
   - The text, and a file's bytes, name and hash, are deleted 7 days
     after they were sent (TEXT_DAYS), whoever has read them
     (2026-12-31). Reading never deletes anything: before, a message was
     deleted once every member's apps had read it, so a read could take
     it away from another app of the same person, and OpenAI's plugin
     review rightly called read_inbox destructive. A post that reaches
     nobody (post in a group with no one else) is deleted at once.
   - What stays: who wrote it, to whom (the inbox rows), when, when each
     member read it, when it was delivered, its size, and a file's type
     and size.

   sweepContent runs this every minute in the delivery loop, and does the
   same to what was written before this existed. */

/* How long a person's apps count as in use (apps, the browser-only
   check). */
export const KEEP_DAYS = 30
/* How long Netby keeps what members write and send. */
export const TEXT_DAYS = 7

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
  delivered: 'Netby deleted this text because it reached nobody, or under the rules before 31 December 2026.',
  expired: 'Netby deleted this text when its time limit ended (7 days after it was sent; 30 days before 31 December 2026).',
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

const KINDS = sql.join(CONTENT_KINDS.map((k) => sql`${k}`), sql`, `)

/* Deletes the content of these posts if they reached nobody (a post in
   a group with no one else in it): there is no one to keep it for. */
export async function forgetUnaddressed(postIds: Array<string>): Promise<number> {
  if (!postIds.length) return 0
  const done = await db.execute(sql`
    update posts p set body = '{}'::jsonb, content_deleted_at = now(), delivered_at = p.created_at
    where p.kind in (${KINDS}) and p.content_deleted_at is null
      and p.id in (${sql.join(postIds.map((id) => sql`${id}::uuid`), sql`, `)})
      and not exists (select 1 from inbox i where i.post_id = p.id)`)
  return done.rowCount ?? 0
}

/* Deletes the content of posts sent more than TEXT_DAYS ago, read or
   not. */
export async function forgetExpired(): Promise<number> {
  const done = await db.execute(sql`
    update posts set body = '{}'::jsonb, content_deleted_at = now()
    where kind in (${KINDS}) and content_deleted_at is null
      and created_at < now() - ${`${TEXT_DAYS} days`}::interval`)
  return done.rowCount ?? 0
}

/* Deletes the bytes of files sent more than TEXT_DAYS ago, downloaded or
   not. The row stays, with its type and size; the name and the hash go.
   Returns how many. */
export async function forgetFiles(limit = 100): Promise<number> {
  const due = await db.execute<{ id: string; group_id: string }>(sql`
    select f.id, f.group_id from files f
    where f.deleted_at is null and f.created_at < now() - ${`${TEXT_DAYS} days`}::interval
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
  const expired = await step(`deleting after ${TEXT_DAYS} days`, forgetExpired, 0)
  const files = await step('deleting files', forgetFiles, 0)
  const purgedGroups = await step('deleting group files', purgeDeletedGroups, 0)
  if (sealed.posts || sealed.files || expired || files || purgedGroups)
    log(`netby content: ${JSON.stringify({ sealedPosts: sealed.posts, sealedFiles: sealed.files, deletedAfterTimeLimit: expired, deletedFiles: files, purgedGroups })}`)
}

/* Whether a member's download marks a file delivered to them. */
export async function recordDownload(fileId: string, userId: string): Promise<void> {
  await db.execute(sql`insert into file_downloads (file_id, user_id) values (${fileId}::uuid, ${userId}) on conflict do nothing`)
}
