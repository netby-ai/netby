import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { NetbyError, deleteGroup, listGroups, readGroup } from '#/lib/netby/store'
import { createFromBrowser, markReadInBrowser, memberCount, myInviteLink, postFromBrowser } from '#/lib/netby/browser'
/* Types from store.ts through `import type` only. A `typeof readGroup` on
   the value import kept the import after the build removed the handlers
   from the browser's copy of this file, and the page got the database
   code and Node's Buffer with it (2026-12-18). */
import type { readGroup as ReadGroup } from '#/lib/netby/store'
import { telegramStatus } from '#/lib/netby/telegram/bot'
import { requireUser } from './signed-in'

/* The server functions behind /groups: the signed-in person's own groups
   and the conversation in one of them, as their assistant reads it
   (read_group). Only groups the person is a member of: listGroups is
   keyed by their id, and readGroup refuses anyone else. Deletion checks the creator on the server. */

export type MyGroup = { groupId: string; title: string; inviteCode: string | null; inviteLink?: string; myAgents?: true; canDelete: boolean; members: Array<{ name: string; you: boolean }> }

export const myGroups = createServerFn().handler(async (): Promise<Array<MyGroup>> => {
  const userId = await requireUser('/groups')
  /* The web page is no client of the inbox: unread counts belong to the
     assistants, so they are left out. */
  const groups = await listGroups(userId, 'web')
  return groups.map(({ unread: _unread, ...g }) => g)
})

/* Telegram's bot, when it is configured: its username, and whether this
   account is linked to a Telegram account. */
export type MyTelegram = { bot: string | null; linked: boolean }

export const myTelegram = createServerFn().handler(async (): Promise<MyTelegram> => {
  const userId = await requireUser('/groups')
  return telegramStatus(userId)
})

/* What the page draws: a message, or a line saying what happened in the
   group (someone joined, left, renamed it). Worded here, so the page only
   lays it out. */
export type GroupItem =
  | { kind: 'message'; at: string; you: boolean; from: string; byHand?: 'telegram' | 'web'; text: string | null; gone?: string; files: Array<{ fileId: string; name: string | null; size: number }> }
  | { kind: 'event'; at: string; text: string }
export type GroupPage = { found: true; title: string; you: string; canDelete: boolean; myAgents: boolean; inviteLink: string | null; alone: boolean; items: Array<GroupItem>; olderThan: string | null } | { found: false }

type Raw = Awaited<ReturnType<typeof ReadGroup>>['items'][number]

/* Why a message's text is not shown: Netby deleted it (content.ts). */
const GONE = { delivered: 'Deleted from Netby after everyone it was for received it.', expired: 'Deleted from Netby 30 days after it was sent.', unreadable: 'No longer readable.' } as const

function itemOf(i: Raw): GroupItem {
  const at = i.at
  const name = (n: string | null | undefined) => (n === 'you' ? 'You' : (n ?? 'A former member'))
  switch (i.kind) {
    case 'message':
      /* My agents: which of the person's apps wrote it. */
      if ('fromYourOwnApp' in i) return { kind: 'message', at, you: false, from: `Your ${i.app}${'forwarded' in i && i.forwarded ? ', forwarded' : ''}`, text: i.text, ...('textDeleted' in i && i.textDeleted ? { gone: GONE[i.textDeleted] } : {}), files: (i.files ?? []).map((f) => ({ fileId: f.fileId, name: 'deleted' in f ? null : f.name, size: f.size })) }
      return { kind: 'message', at, you: i.you, from: i.you ? 'You' : name(i.from), ...('byHand' in i && i.byHand ? { byHand: i.via } : {}), text: i.text, ...('textDeleted' in i && i.textDeleted ? { gone: GONE[i.textDeleted] } : {}), files: (i.files ?? []).map((f) => ({ fileId: f.fileId, name: 'deleted' in f ? null : f.name, size: f.size })) }
    case 'joined':
      return { kind: 'event', at, text: `${name(i.member)} joined` }
    case 'left':
      return { kind: 'event', at, text: `${name(i.member)} left` }
    case 'recoded':
      return { kind: 'event', at, text: `${name(i.by)} made a new invite code` }
    case 'named':
      return { kind: 'event', at, text: `${i.from} is now called ${i.to}` }
    case 'renamed':
      return { kind: 'event', at, text: `${name(i.by)} renamed the group from ${i.from} to ${i.to}` }
    default:
      return { kind: 'message', at, you: i.you, from: i.you ? 'You' : name(i.from), text: i.content == null ? null : JSON.stringify(i.content, null, 2), files: [] }
  }
}

export const myGroup = createServerFn()
  /* The validator runs in the browser too, so it is written here rather
     than taken from store.ts. */
  .inputValidator((input: unknown) => z.object({ groupId: z.uuid(), before: z.string().max(40).optional() }).parse(input))
  .handler(async ({ data }): Promise<GroupPage> => {
    const userId = await requireUser(`/groups/${data.groupId}`)
    try {
      const page = await readGroup(userId, { ...data, limit: 50 }, 'web')
      /* What the page shows is read here, for someone who uses Netby
         only in the browser (browser.ts). */
      if (page.items.length) await markReadInBrowser(userId, data.groupId, new Date(page.items[0]!.at), data.before ? new Date(data.before) : null)
      return { found: true, title: page.title ?? '', you: page.you, canDelete: page.canDelete, myAgents: !!page.myAgents, inviteLink: await myInviteLink(userId, data.groupId), alone: !page.myAgents && (await memberCount(data.groupId)) === 1, items: page.items.map(itemOf), olderThan: page.olderThan }
    } catch (e) {
      if (e instanceof NetbyError) return { found: false }
      throw e
    }
  })

/* POST-only server function; auth and ownership are checked again at deletion. */
export const deleteMyGroup = createServerFn({ method: 'POST' })
  .inputValidator((input: unknown) => z.object({ groupId: z.uuid(), confirm: z.literal(true) }).parse(input))
  .handler(async ({ data }): Promise<{ deleted: boolean; error?: string }> => {
    const userId = await requireUser(`/groups/${data.groupId}`)
    try {
      await deleteGroup(userId, data)
      return { deleted: true }
    } catch (e) {
      if (e instanceof NetbyError) return { deleted: false, error: e.message }
      throw e
    }
  })

/* A message typed on the group's page: it goes to every other member,
   marked as typed by the person (browser.ts). */
/* MAX_TEXT in store.ts; written out here since the validator runs in the browser too. */
const MAX_MESSAGE = 4000
export const sendToMyGroup = createServerFn({ method: 'POST' })
  .inputValidator((input: unknown) => z.object({ groupId: z.uuid(), text: z.string().trim().min(1).max(MAX_MESSAGE) }).parse(input))
  .handler(async ({ data }): Promise<{ sent: boolean; error?: string }> => {
    const userId = await requireUser(`/groups/${data.groupId}`)
    try {
      await postFromBrowser(userId, data.groupId, data.text)
      return { sent: true }
    } catch (e) {
      if (e instanceof NetbyError) return { sent: false, error: e.message }
      throw e
    }
  })

/* A group started on /groups (browser.ts). The title follows the same
   rules as an agent's create_group (store.ts), written out here since the
   validator runs in the browser too. */
const TITLE = /^[\p{L}\p{N} .,'&!?-]+$/u
export const createMyGroup = createServerFn({ method: 'POST' })
  .inputValidator((input: unknown) => z.object({ title: z.string() }).parse(input))
  .handler(async ({ data }): Promise<{ groupId: string } | { error: string }> => {
    const userId = await requireUser('/groups')
    const title = data.title.trim()
    if (!title) return { error: 'Write what the group is for, for example Release on Thursday.' }
    if (title.length > 60) return { error: 'Make the name shorter: 60 characters at most.' }
    if (!TITLE.test(title)) return { error: "Use letters, digits, spaces and . , ' & ! ? - only." }
    try {
      const g = await createFromBrowser(userId, title)
      return { groupId: g.id }
    } catch (e) {
      if (e instanceof NetbyError) return { error: e.message }
      throw e
    }
  })
