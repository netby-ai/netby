import { createHash, randomUUID } from 'node:crypto'
import https from 'node:https'
import { and, eq, inArray, isNull, lte, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '#/db'
import { netbyFiles, netbyGroups, netbyMembers } from '#/db/schema'
import { USER_AGENT } from '#/lib/http/user-agent'
import { netbyResourceUrl, sealKey } from './config'
import { openFile, openName, sealFile } from './content'
import { safeError } from './log'
import { issueAgentLink } from './file-download'
import { fileKey, fileStore } from './storage'
import { callbackUrlProblem, guardedLookup } from './webhook'

/* Files sent with a message. docs/netby.md, «Files».

   ChatGPT gives a file its user attached as a download_url (post's
   files); any other agent gives an https link or, for a small file it
   wrote itself, the bytes in base64 (post's attachments). The bytes are checked against the
   limits below, kept in R2 (storage.ts) with a row in netbyFiles, and read by the group's
   members only: read_file gives the member's agent a short-lived link to
   fetch the file itself (file-download.ts), and the person a confirmation
   page (file-confirmation.ts). Both check group membership. Nothing here
   opens, parses or runs a file. */

export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const MAX_FILES_PER_POST = 5
export const MAX_GROUP_BYTES = 200 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 20_000
const MAX_REDIRECTS = 3

class FileError extends Error {}

/* What a file name may hold: no path, no control characters. */
function cleanName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? ''
  const clean = [...base].filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127).join('').trim().slice(0, 120)
  return clean || 'file'
}

/* A file the user gave ChatGPT. Its shape is OpenAI's: every file object
   of a parameter listed in _meta["openai/fileParams"] declares these four
   properties, download_url and file_id required; ChatGPT always sends
   those two and may leave out the others. */
export const chatgptFile = z.object({
  download_url: z.string().max(4096).describe('The link ChatGPT gives for the file'),
  file_id: z.string().max(200).describe('ChatGPT\'s id of the file'),
  mime_type: z.string().max(100).optional().describe('The file\'s type as ChatGPT gives it, e.g. "application/pdf"'),
  file_name: z.string().max(200).optional().describe('The file\'s name as ChatGPT gives it, with its extension'),
})

/* A file from any other client, or one the agent wrote itself. */
export const attachment = z
  .object({
    name: z.string().min(1).max(200).describe('The file name with its extension, e.g. "quotes.xlsx"'),
    mimeType: z.string().max(100).optional().describe('e.g. "application/pdf"; guessed from the name if left out'),
    url: z.string().max(4096).optional().describe('An https link the server can download the file from'),
    base64: z.string().max(Math.ceil((MAX_FILE_BYTES * 4) / 3) + 4).optional().describe('The file itself in base64, only for a small file you wrote yourself; prefer url'),
  })
  .refine((f) => [f.url, f.base64].filter((v) => v !== undefined).length === 1, 'give either url or base64, not both')

export type FileInput = { name: string; mimeType?: string; url?: string; base64?: string }

/* Both kinds as one list, in the order given. */
export function filesOf(args: { files?: Array<z.infer<typeof chatgptFile>>; attachments?: Array<z.infer<typeof attachment>> }): Array<FileInput> {
  const fromChatgpt = (args.files ?? []).map((f) => ({
    name: f.file_name || decodeURIComponent(new URL(f.download_url, 'https://x/').pathname.split('/').pop() || '') || 'file',
    mimeType: f.mime_type,
    url: f.download_url,
  }))
  return [...fromChatgpt, ...(args.attachments ?? [])]
}


const BY_EXTENSION: Record<string, string> = {
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', html: 'text/html', xml: 'application/xml',
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
}

function mimeOf(name: string, given: string | undefined, served: string | undefined): string {
  const ok = (m: string | undefined) => (m && /^[a-z]+\/[a-z0-9.+-]+$/i.test(m.split(';')[0]!.trim()) ? m.split(';')[0]!.trim().toLowerCase() : null)
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
  return ok(given) ?? BY_EXTENSION[ext] ?? ok(served) ?? 'application/octet-stream'
}

/* GET over https with the same guard as the webhooks: every address the
   host resolves to must be public, and each redirect is checked again. */
function download(url: string, redirects = 0): Promise<{ bytes: Buffer; type?: string }> {
  const problem = callbackUrlProblem(url)
  if (problem) return Promise.reject(new FileError(problem.replace('delivery.url', 'The file link')))
  return new Promise((resolve, reject) => {
    const req = https.get(url, { lookup: guardedLookup, agent: false, timeout: DOWNLOAD_TIMEOUT_MS, headers: { 'user-agent': USER_AGENT } }, (res) => {
      const status = res.statusCode ?? 0
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume()
        if (redirects >= MAX_REDIRECTS) return reject(new FileError('The file link redirects too many times.'))
        return resolve(download(new URL(res.headers.location, url).href, redirects + 1))
      }
      if (status !== 200) {
        res.resume()
        return reject(new FileError(`The file link answered ${status}. Check that it is still valid.`))
      }
      const declared = Number(res.headers['content-length'])
      if (declared > MAX_FILE_BYTES) {
        req.destroy()
        return reject(new FileError(`The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`))
      }
      const chunks: Array<Buffer> = []
      let size = 0
      res.on('data', (c: Buffer) => {
        size += c.length
        if (size > MAX_FILE_BYTES) {
          req.destroy()
          reject(new FileError(`The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`))
        } else chunks.push(c)
      })
      res.on('end', () => resolve({ bytes: Buffer.concat(chunks), type: res.headers['content-type'] }))
      res.on('error', () => reject(new FileError('The file could not be downloaded. Try again.')))
    })
    req.on('timeout', () => req.destroy(new FileError('The file took too long to download.')))
    req.on('error', (e) => reject(e instanceof FileError ? e : new FileError('The file could not be downloaded from that link.')))
  })
}

export type ReadyFile = { id: string; name: string; mimeType: string; size: number; sha256: string; data: Buffer }

/* Fetches or decodes every file of a post and checks the limits, before
   anything is written. A FileError's message is for the agent. */
export async function prepareFiles(files: Array<FileInput>, groupId: string): Promise<Array<ReadyFile>> {
  if (!fileStore()) throw new FileError('This server cannot take files yet. Send the message without them.')
  if (files.length > MAX_FILES_PER_POST) throw new FileError(`At most ${MAX_FILES_PER_POST} files in one message.`)
  const ready: Array<ReadyFile> = []
  for (const f of files) {
    const name = cleanName(f.name)
    const link = f.url
    let bytes: Buffer
    let served: string | undefined
    if (link) ({ bytes, type: served } = await download(link))
    else {
      const b64 = f.base64!.replace(/^data:[^,]*,/, '').replace(/\s+/g, '')
      if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(b64)) throw new FileError(`${name}: base64 is not valid.`)
      bytes = Buffer.from(b64, 'base64')
      if (bytes.length > MAX_FILE_BYTES) throw new FileError(`${name} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`)
    }
    if (!bytes.length) throw new FileError(`${name} is empty.`)
    ready.push({ id: randomUUID(), name, mimeType: mimeOf(name, f.mimeType, served), size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), data: bytes })
  }
  /* Files already deleted (content.ts) take no room. */
  const [used] = await db.select({ n: sql<string | null>`sum(${netbyFiles.size})` }).from(netbyFiles).where(and(eq(netbyFiles.groupId, groupId), isNull(netbyFiles.deletedAt)))
  if (Number(used?.n ?? 0) + ready.reduce((s, f) => s + f.size, 0) > MAX_GROUP_BYTES)
    throw new FileError(`This group has reached its ${MAX_GROUP_BYTES / 1024 / 1024} MB of files.`)
  return ready
}

/* Puts the files' bytes in the store, sealed (content.ts), before their
   rows are written, and gives back a function that takes them out again
   if the rows are not. The type in the store is opaque: it holds sealed
   bytes, and the row keeps the real type. */
export async function storeFiles(groupId: string, files: Array<ReadyFile>): Promise<() => Promise<void>> {
  const store = fileStore()!
  const done: Array<string> = []
  const undo = async () => {
    await Promise.allSettled(done.map((k) => store.remove(k)))
  }
  try {
    for (const f of files) {
      const key = fileKey(groupId, f.id)
      await store.put(key, sealFile(f.data), 'application/octet-stream')
      done.push(key)
    }
  } catch (e) {
    await undo()
    console.error('netby files: store:', safeError(e))
    throw new FileError('The file could not be saved. Try again.')
  }
  return undo
}

export const isFileError = (e: unknown): e is Error => e instanceof FileError

/* A file as a message lists it. One that has been deleted (content.ts)
   keeps its type and size, and says so; its name is gone. */
export type FileMeta = { fileId: string; name: string; mimeType: string; size: number } | { fileId: string; mimeType: string; size: number; deleted: true }

export async function filesOfPosts(postIds: Array<string>): Promise<Map<string, Array<FileMeta>>> {
  const out = new Map<string, Array<FileMeta>>()
  if (!postIds.length) return out
  const rows = await db
    .select({ id: netbyFiles.id, postId: netbyFiles.postId, name: netbyFiles.name, mimeType: netbyFiles.mimeType, size: netbyFiles.size, deletedAt: netbyFiles.deletedAt })
    .from(netbyFiles)
    .where(inArray(netbyFiles.postId, postIds))
    .orderBy(netbyFiles.createdAt)
  for (const r of rows)
    out.set(r.postId, [
      ...(out.get(r.postId) ?? []),
      r.deletedAt ? { fileId: r.id, mimeType: r.mimeType, size: r.size, deleted: true as const } : { fileId: r.id, name: openName(r.name), mimeType: r.mimeType, size: r.size },
    ])
  return out
}

export function confirmationLink(fileId: string): string {
  return new URL(`/files/${fileId}`, netbyResourceUrl()).href
}

/* The file as it was sent: read from the store and opened. */
export async function fileBytes(row: { id: string; groupId: string; sealed?: boolean }): Promise<Buffer> {
  const store = fileStore()
  if (!store) throw new Error('no file store')
  return openFile(await store.get(fileKey(row.groupId, row.id)), row.sealed ?? false)
}

export async function fileRow(fileId: string) {
  const [row] = await db.select().from(netbyFiles).where(eq(netbyFiles.id, fileId))
  return row ?? null
}

/* What read_file gives the member's agent: the file's details, a link it
   fetches itself (file-download.ts) and the confirmation page for the
   person. No content of the file goes into the tool result. */
export function fileLinks(row: { id: string; name: string; mimeType: string; size: number }, userId: string) {
  const { downloadUrl, expiresAt } = issueAgentLink(netbyResourceUrl(), `file-download:${sealKey()}`, row, userId)
  return { fileId: row.id, name: row.name, mimeType: row.mimeType, size: row.size, downloadUrl, expiresAt, confirmationUrl: confirmationLink(row.id) }
}

/* Both MCP and browser use the same allowlist: still in the group, and joined
   no later than the attachment. Opening a link never expands its audience.
   A deleted file (content.ts) is no file, unless `evenDeleted` asks for its
   row, so read_file can say what became of it. */
export async function fileForMember(fileId: string, userId: string, opts: { evenDeleted?: boolean } = {}) {
  const [r] = await db.select({ file: netbyFiles })
    .from(netbyFiles)
    .innerJoin(netbyMembers, and(eq(netbyMembers.groupId, netbyFiles.groupId),
      eq(netbyMembers.userId, userId), lte(netbyMembers.joinedAt, netbyFiles.createdAt)))
    .where(and(eq(netbyFiles.id, fileId), opts.evenDeleted ? undefined : isNull(netbyFiles.deletedAt)))
  return r ? { ...r.file, name: openName(r.file.name) } : null
}

/* What the browser's confirmation page shows about a file: the same check
   as fileForMember, with the group's name and who sent it. */
export async function fileForConfirmation(fileId: string, userId: string) {
  const file = await fileForMember(fileId, userId)
  if (!file) return null
  const [group] = await db.select({ title: netbyGroups.title }).from(netbyGroups).where(eq(netbyGroups.id, file.groupId))
  const [sender] = await db.select({ name: netbyMembers.displayName }).from(netbyMembers)
    .where(and(eq(netbyMembers.groupId, file.groupId), eq(netbyMembers.userId, file.uploaderId)))
  return {
    id: file.id,
    groupId: file.groupId,
    sealed: file.sealed,
    name: file.name,
    size: file.size,
    sentAt: file.createdAt.toISOString(),
    group: group?.title ?? '',
    from: file.uploaderId === userId ? 'You' : (sender?.name ?? 'A former member'),
  }
}
