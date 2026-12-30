import { createHmac, timingSafeEqual } from 'node:crypto'
import { netbyResourceUrl, sealKey } from './config'

/* Invite links (docs/netby.md, «Invite links»). A group's link is
   https://netby.ai/join/<code>?by=<ref>: the code lets the person in, as it
   always did, and `ref` says which member sent it, so /admin can count who
   brings in whom. Anyone who opens the link can join: in Telegram, with
   their own agent, or in the browser (invite-page.ts).

   `ref` is a short keyed hash of the group and the member, not their id:
   it names nobody outside the group, and it is found again by hashing each
   member of the group (groups are small). Hex only, so it fits Telegram's
   /start payload (A-Z a-z 0-9 _ -, 64 at most) after the code and a `_`. */

export const CODE = /^[A-Z2-9]{8}$/
const REF = /^[0-9a-f]{12}$/

export function inviteRef(groupId: string, userId: string): string {
  return createHmac('sha256', `invite:${sealKey()}`).update(`${groupId}:${userId}`).digest('hex').slice(0, 12)
}

/* Which of these members a ref names, if any. */
export function inviterOf(groupId: string, ref: string | null | undefined, memberIds: Array<string>): string | null {
  if (!ref || !REF.test(ref)) return null
  const given = Buffer.from(ref)
  return memberIds.find((id) => timingSafeEqual(Buffer.from(inviteRef(groupId, id)), given)) ?? null
}

export const inviteOrigin = () => netbyResourceUrl().origin

/* The link a member sends. */
export function inviteLink(code: string, groupId: string, userId: string): string {
  return `${inviteOrigin()}/join/${code}?by=${inviteRef(groupId, userId)}`
}

/* Telegram's payload for the same invite: `<code>_<ref>`, or the code alone. */
export const telegramPayload = (code: string, ref: string | null) => (ref && REF.test(ref) ? `${code}_${ref}` : code)

export function parseTelegramPayload(payload: string): { code: string; ref: string | null } | null {
  const m = /^([A-Za-z2-9]{8})(?:_([0-9a-f]{12}))?$/.exec(payload.trim())
  return m ? { code: m[1]!.toUpperCase(), ref: m[2] ?? null } : null
}

/* What an agent is given to join with: the bare code, or the whole link a
   friend pasted (netby.ai/join/<code>?by=<ref>, with or without https://;
   /j/<code>, the first form of the link, works too).
   Null when it is neither. */
export function parseInvite(input: string): { code: string; ref: string | null } | null {
  const s = input.trim()
  if (/^[A-Za-z2-9]{8}$/.test(s)) return { code: s.toUpperCase(), ref: null }
  const m = /(?:^|\/)(?:join|j)\/([A-Za-z2-9]{8})(?:[/?#]|$)/.exec(s)
  if (!m) return null
  const by = /[?&]by=([0-9a-f]{12})(?:[&#]|$)/.exec(s)
  return { code: m[1]!.toUpperCase(), ref: by?.[1] ?? null }
}

/* The ready invite a group's creator forwards (src/lib/invite-text.ts). */
export { inviteMessage } from '#/lib/invite-text'
