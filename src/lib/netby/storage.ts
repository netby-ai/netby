import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

/* Where the bytes of files sent with a message live (docs/netby.md,
   «Files»): Cloudflare R2, over the S3 API. The key of a file is
   files/<group id>/<file id>, so a group's files are one prefix.

   R2 needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and
   R2_BUCKET; R2_ENDPOINT replaces the account's endpoint (the check
   script points it at a stand-in). Without them, NETBY_FILES_DIR keeps the
   bytes in a folder, for development and the check; production never sets
   it. With neither, sending a file is refused and the rest of Netby works. */

export type FileStore = {
  put(key: string, bytes: Buffer, mimeType: string): Promise<void>
  get(key: string): Promise<Buffer>
  getRange(key: string, start: number, endInclusive: number): Promise<Buffer>
  remove(key: string): Promise<void>
  removeGroup(groupId: string): Promise<void>
}

export const fileKey = (groupId: string, fileId: string) => `files/${groupId}/${fileId}`

const R2_VARS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'] as const
const r2Configured = () => R2_VARS.every((k) => process.env[k])

let client: S3Client | null = null
function s3() {
  client ??= new S3Client({
    region: 'auto',
    endpoint: process.env.R2_ENDPOINT || `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
    /* Plain bodies: the SDK's default CRC32 trailers are not needed for a
       file whose sha256 is already kept, and the stand-in reads plain. */
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  })
  return client
}

/* Check before buffering and cap reads if the storage endpoint ignores or
   misreports Range. Never silently fall back to reading the whole object. */
export async function consumeRange(
  body: ReadableStream<Uint8Array>, status: number | undefined, contentRange: string | undefined,
  start: number, end: number,
): Promise<Buffer> {
  const size = end - start + 1
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange ?? '')
  if (status !== 206 || !match || Number(match[1]) !== start || Number(match[2]) !== end || Number(match[3]) <= end) {
    void body.cancel().catch(() => {})
    throw new Error('File storage did not return the requested byte range.')
  }
  const reader = body.getReader()
  const bytes = Buffer.alloc(size)
  let read = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      if (next.value.byteLength > size - read) {
        void reader.cancel().catch(() => {})
        throw new Error('File storage exceeded the requested byte range.')
      }
      bytes.set(next.value, read)
      read += next.value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  if (read !== size) throw new Error('File storage returned an incomplete byte range.')
  return bytes
}

const r2: FileStore = {
  async put(key, bytes, mimeType) {
    await s3().send(new PutObjectCommand({ Bucket: process.env.R2_BUCKET, Key: key, Body: bytes, ContentLength: bytes.length, ContentType: mimeType }))
  },
  async get(key) {
    const out = await s3().send(new GetObjectCommand({ Bucket: process.env.R2_BUCKET, Key: key }))
    if (!out.Body) throw new Error(`no bytes for ${key}`)
    return Buffer.from(await out.Body.transformToByteArray())
  },
  async getRange(key, start, endInclusive) {
    const out = await s3().send(new GetObjectCommand({
      Bucket: process.env.R2_BUCKET, Key: key, Range: `bytes=${start}-${endInclusive}`,
    }))
    if (!out.Body) throw new Error(`no bytes for ${key}`)
    return consumeRange(out.Body.transformToWebStream(), out.$metadata.httpStatusCode, out.ContentRange, start, endInclusive)
  },
  async remove(key) {
    await s3().send(new DeleteObjectCommand({ Bucket: process.env.R2_BUCKET, Key: key }))
  },
  async removeGroup(groupId) {
    const prefix = `files/${groupId}/`
    let token: string | undefined
    do {
      const page = await s3().send(new ListObjectsV2Command({ Bucket: process.env.R2_BUCKET, Prefix: prefix, ContinuationToken: token }))
      for (const object of page.Contents ?? []) {
        if (!object.Key?.startsWith(prefix)) throw new Error('Unexpected file outside group prefix.')
        await r2.remove(object.Key)
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined
      if (page.IsTruncated && !token) throw new Error('Incomplete group file listing.')
    } while (token)
  },
}

function folder(root: string): FileStore {
  const path = (key: string) => {
    const p = resolve(root, key)
    if (!p.startsWith(resolve(root) + '/')) throw new Error(`bad key ${key}`)
    return p
  }
  return {
    async put(key, bytes) {
      await mkdir(dirname(path(key)), { recursive: true })
      await writeFile(path(key), bytes)
    },
    get: (key) => readFile(path(key)),
    async getRange(key, start, endInclusive) {
      const handle = await open(path(key), 'r')
      try {
        const bytes = Buffer.alloc(endInclusive - start + 1)
        let read = 0
        while (read < bytes.length) {
          const part = await handle.read(bytes, read, bytes.length - read, start + read)
          if (!part.bytesRead) throw new Error('The local file ended before the requested range.')
          read += part.bytesRead
        }
        return bytes
      } finally {
        await handle.close()
      }
    },
    remove: (key) => rm(path(key), { force: true }),
    removeGroup: (groupId) => rm(path(`files/${groupId}`), { recursive: true, force: true }),
  }
}

/* The store in use, or null when files are not set up. */
export function fileStore(): FileStore | null {
  if (r2Configured()) return r2
  if (process.env.NETBY_FILES_DIR && process.env.NODE_ENV !== 'production') return folder(join(process.env.NETBY_FILES_DIR))
  return null
}
