import { USER_AGENT } from '#/lib/http/user-agent'
import { telegramApiBase, telegramToken } from './config'

/* Calls to Telegram's Bot API. The token is in every URL, so no URL is
   ever logged or put in an error: failures carry the method and
   Telegram's own description only. */

export type TgResult<T> = { ok: true; result: T } | { ok: false; status: number; description: string; retryAfter?: number }

export class TelegramError extends Error {}

type Answer<T> = { ok: boolean; result?: T; error_code?: number; description?: string; parameters?: { retry_after?: number; migrate_to_chat_id?: number } }

async function call<T>(method: string, init: { json?: unknown; form?: FormData }, timeoutMs = 15_000): Promise<TgResult<T>> {
  const token = telegramToken()
  if (!token) return { ok: false, status: 0, description: 'TELEGRAM_BOT_TOKEN is not set' }
  let res: Response
  try {
    res = await fetch(`${telegramApiBase()}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'user-agent': USER_AGENT, ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: init.json !== undefined ? JSON.stringify(init.json) : init.form,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    /* A network error's message may name the host, never the path. */
    return { ok: false, status: 0, description: (e as Error)?.name === 'TimeoutError' ? 'timeout' : 'network error' }
  }
  let body: Answer<T>
  try {
    body = (await res.json()) as Answer<T>
  } catch {
    return { ok: false, status: res.status, description: `HTTP ${res.status}` }
  }
  if (body.ok) return { ok: true, result: body.result as T }
  return { ok: false, status: body.error_code ?? res.status, description: (body.description ?? `HTTP ${res.status}`).slice(0, 200), retryAfter: body.parameters?.retry_after }
}

export const tg = <T = unknown>(method: string, params: Record<string, unknown> = {}) => call<T>(method, { json: params })

export type TgMessage = { message_id: number }

export function sendDocument(chatId: number, file: { name: string; mimeType: string; bytes: Uint8Array }, extra: Record<string, unknown> = {}) {
  const form = new FormData()
  form.set('chat_id', String(chatId))
  for (const [k, v] of Object.entries(extra)) form.set(k, typeof v === 'string' ? v : JSON.stringify(v))
  form.set('document', new Blob([new Uint8Array(file.bytes)], { type: file.mimeType }), file.name)
  return call<TgMessage>('sendDocument', { form }, 60_000)
}

/* A file a person sent the bot: Telegram's getFile, then its bytes. Bots
   may download files up to 20 MB; Netby takes 10. */
export async function downloadFile(fileId: string, maxBytes: number): Promise<Buffer> {
  const info = await tg<{ file_path?: string; file_size?: number }>('getFile', { file_id: fileId })
  if (!info.ok || !info.result.file_path) throw new TelegramError(`getFile failed: ${info.ok ? 'no path' : info.description}`)
  if ((info.result.file_size ?? 0) > maxBytes) throw new TelegramError('too large')
  let res: Response
  try {
    res = await fetch(`${telegramApiBase()}/file/bot${telegramToken()}/${info.result.file_path}`, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(30_000) })
  } catch {
    throw new TelegramError('download failed')
  }
  if (!res.ok) throw new TelegramError(`download failed: HTTP ${res.status}`)
  const bytes = Buffer.from(await res.arrayBuffer())
  if (bytes.length > maxBytes) throw new TelegramError('too large')
  return bytes
}

/* The bot's own username, asked once per process. */
let me: Promise<string | null> | null = null
export function botUsername(): Promise<string | null> {
  me ??= tg<{ username?: string }>('getMe').then((r) => {
    if (r.ok && r.result.username) return r.result.username
    me = null
    return null
  })
  return me
}
