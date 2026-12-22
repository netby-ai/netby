import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/* Secrets at rest and state in flight, keyed by the caller's key
   (sealKey in src/lib/netby/config.ts: SEAL_KEY). seal/open hold the
   webhook secrets apps give when they subscribe and the text of messages
   (src/lib/netby/content.ts); sealBytes/openBytes hold files.

   seal/open: AES-256-GCM, for refresh tokens in the database. A row read
   without the key is a blob; a row tampered with fails to open.

   sign/verify: HMAC-SHA256, for the state a connect flow carries through
   the provider and back in a cookie — who started it, in which
   organisation, and the PKCE verifier — so the callback can trust it
   without a table. */

/* Whatever form the key comes in (Render generates a base64 string), it is
   hashed to the 32 bytes AES-256 needs, once per purpose. */
function derive(key: string, purpose: string): Buffer {
  return createHash('sha256').update(`${purpose}:${key}`).digest()
}

const VERSION = 'v1'

export function seal(key: string, plain: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', derive(key, 'seal'), iv)
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.')
}

export function open(key: string, sealed: string): string {
  const [version, iv, tag, body] = sealed.split('.')
  if (version !== VERSION || !iv || !tag || !body) throw new Error('Not a sealed value')
  const decipher = createDecipheriv('aes-256-gcm', derive(key, 'seal'), Buffer.from(iv, 'base64url'))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8')
}

/* The same for bytes (files at rest): MAGIC, the 12-byte iv, the 16-byte
   tag, then the ciphertext. */
const MAGIC = Buffer.from('NBS1')

export function sealBytes(key: string, plain: Uint8Array): Buffer {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', derive(key, 'seal'), iv)
  const body = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body])
}

export const looksSealed = (bytes: Uint8Array) => bytes.length >= 32 && Buffer.from(bytes.subarray(0, 4)).equals(MAGIC)

export function openBytes(key: string, sealed: Uint8Array): Buffer {
  const b = Buffer.from(sealed)
  if (!looksSealed(b)) throw new Error('Not sealed bytes')
  const decipher = createDecipheriv('aes-256-gcm', derive(key, 'seal'), b.subarray(4, 16))
  decipher.setAuthTag(b.subarray(16, 32))
  return Buffer.concat([decipher.update(b.subarray(32)), decipher.final()])
}

export function sign(key: string, payload: object): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const mac = createHmac('sha256', derive(key, 'sign')).update(body).digest('base64url')
  return `${body}.${mac}`
}

export function verify<T>(key: string, token: string | null | undefined): T | null {
  if (!token) return null
  const [body, mac] = token.split('.')
  if (!body || !mac) return null
  const expected = createHmac('sha256', derive(key, 'sign')).update(body).digest()
  const given = Buffer.from(mac, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T
  } catch {
    return null
  }
}

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url')

/* PKCE: the verifier stays with us, its hash goes to the provider. */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}
