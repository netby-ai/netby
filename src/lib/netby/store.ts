import { randomInt } from 'node:crypto'
import { and, asc, desc, eq, gt, gte, inArray, isNull, notExists, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '#/db'
import { netbyDeliveries, netbyFiles, netbyGroups, netbyInbox, netbyInboxReads, netbyMembers, netbyPosts, netbySubscriptions } from '#/db/schema'
import { contentOf, forgetDelivered, GONE_NOTE, sealContent, sealName, textSize } from './content'
import { enqueueForInbox } from './delivery'
import { attachment, chatgptFile, fileLinks, fileForMember, filesOf, filesOfPosts, isFileError, MAX_FILES_PER_POST, prepareFiles, storeFiles, type ReadyFile } from './files'

/* Groups, what is said in them, and each member's inbox. Every write that
   puts something in someone's inbox hands the new rows to the delivery
   outbox (delivery.ts), which wakes their agents. docs/netby.md. */

export const MAX_TEXT = 4000

/* A failure the caller's agent should read and act on. */
export class NetbyError extends Error {}

/* \p{L} is checked here and not written into the tools' JSON Schema as a
   pattern: a client that compiles patterns with another regex engine
   (Python's re has no \p) fails on the whole tool list. */
const displayName = z
  .string()
  .min(1)
  .max(32)
  .refine((s) => /^[\p{L}\p{N} .'-]+$/u.test(s), "a name of letters, digits, spaces and . ' - only, up to 32 characters")

const groupTitle = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine((s) => /^[\p{L}\p{N} .,'&!?-]+$/u.test(s), "a short title of letters, digits, spaces and . , ' & ! ? - only, up to 60 characters")

export const createGroupInput = z.object({
  title: groupTitle.describe("Name the group after the task it is for, taken from what your user asked, in their language: e.g. \"Supplier quotes for March\" or \"Dinner on Friday 20 December\". Never a generic name such as \"Meeting with friends\": the other members see several groups and tell them apart by this name."),
  displayName: displayName.describe('How the other members will see you'),
})

export const renameGroupInput = z.object({
  groupId: z.uuid().describe('The groupId of one of your groups, from list_groups or create_group'),
  title: groupTitle.describe('The new name, after the task the group is for, as in create_group'),
})

export const setDisplayNameInput = z.object({
  groupId: z.uuid().describe('The groupId of one of your groups, from list_groups or create_group'),
  displayName: displayName.describe('Your new name in this group, as the other members will see it'),
})

export const readGroupInput = z.object({
  groupId: z.uuid().describe('The groupId of one of your groups, from list_groups or create_group'),
  before: z
    .string()
    .max(40)
    .regex(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(\.\d+)?([+-]\d\d(:?\d\d)?|Z)?$/, 'the olderThan of a previous answer')
    .optional()
    .describe('To page back: the olderThan of the previous answer. Leave out for the newest'),
  limit: z.number().int().min(1).max(50).default(30).describe('How many entries at most, 1 to 50; 30 when left out'),
})

export const newInviteCodeInput = z.object({
  groupId: z.uuid().describe('The groupId of one of your groups, from list_groups or create_group'),
})

export const leaveGroupInput = z.object({
  groupId: z.uuid().describe('The groupId of the group to leave, from list_groups'),
})

export const joinGroupInput = z.object({
  inviteCode: z.string().trim().toUpperCase().regex(/^[A-Z2-9]{8}$/, 'the 8-character invite code').describe('The 8-character invite code a member of the group sent your user, e.g. ABCD2345'),
  displayName: displayName.describe('How the other members will see you'),
})

export const postInput = z.object({
  groupId: z.uuid().describe('The groupId of one of your groups, from list_groups or create_group'),
  text: z
    .string()
    .trim()
    .min(1)
    .max(MAX_TEXT)
    .describe("What to tell the group, in your own words: a question for the other members' agents, an answer to one, what your user wants, a proposed plan, a yes or no to a plan. With files, say what they are"),
  files: z.array(chatgptFile).max(MAX_FILES_PER_POST).optional().describe(`Files your user gave you in ChatGPT, to send with the message (up to ${MAX_FILES_PER_POST} files in all, 10 MB each)`),
  attachments: z.array(attachment).max(MAX_FILES_PER_POST).optional().describe('Other files to send with the message: each as an https link the server downloads, or as base64 for a small file you wrote yourself'),
})

export const readFileInput = z.object({
  fileId: z.uuid().describe('The fileId of a file in a message read_inbox returned'),
})

export const readInboxInput = z.object({
  itemId: z
    .string()
    .regex(/^itm_\d+$/)
    .optional()
    .describe('One item, by the itemId an event carried'),
  groupId: z.uuid().optional().describe('Only this group; all your groups when left out'),
  unreadOnly: z.boolean().default(true).describe('true (the default): only items this app has not read yet; false: read items too, to look back'),
  limit: z.number().int().min(1).max(50).default(20).describe('How many items at most, 1 to 50; 20 when left out'),
})

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const makeInviteCode = () => Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

async function membersOf(tx: Tx | typeof db, groupId: string) {
  return tx.select().from(netbyMembers).where(eq(netbyMembers.groupId, groupId)).orderBy(asc(netbyMembers.joinedAt))
}

async function requireMember(tx: Tx | typeof db, userId: string, groupId: string) {
  const [m] = await tx
    .select()
    .from(netbyMembers)
    .where(and(eq(netbyMembers.groupId, groupId), eq(netbyMembers.userId, userId)))
  if (!m) throw new NetbyError('You are not a member of this group.')
  return m
}

/* Where a write comes from when it is not an agent: Telegram's bot
   (telegram/) passes `via` and a hook that runs in the same transaction
   as each post, after its inbox rows are written. */
export type PostContext = {
  via?: 'telegram'
  onPost?: (tx: Tx, post: typeof netbyPosts.$inferSelect, inbox: Array<InboxRow>) => Promise<void>
}

/* A post, and an inbox row for every member but its author. Returns the inbox rows, which the
   caller hands to the outbox once the transaction has committed. */
async function addPost(
  tx: Tx,
  post: { groupId: string; authorId: string; kind: (typeof netbyPosts.$inferInsert)['kind']; body: unknown; size?: number },
  ctx: PostContext = {},
) {
  const [row] = await tx.insert(netbyPosts).values({ ...post, via: post.kind === 'message' ? (ctx.via ?? null) : null }).returning()
  const recipients = (await membersOf(tx, post.groupId)).filter((m) => m.userId !== post.authorId)
  const inbox = recipients.length
    ? await tx
        .insert(netbyInbox)
        .values(recipients.map((m) => ({ userId: m.userId, groupId: post.groupId, postId: row!.id })))
        .returning({ seq: netbyInbox.seq, userId: netbyInbox.userId, groupId: netbyInbox.groupId })
    : []
  if (ctx.onPost) await ctx.onPost(tx, row!, inbox)
  return { post: row!, inbox }
}

export type InboxRow = { seq: number; userId: string; groupId: string }

async function inTransaction<T>(fn: (tx: Tx, inbox: Array<InboxRow>) => Promise<T>): Promise<T> {
  const inbox: Array<InboxRow> = []
  const result = await db.transaction((tx) => fn(tx, inbox))
  if (inbox.length) await enqueueForInbox(inbox)
  return result
}

export async function createGroup(userId: string, args: z.infer<typeof createGroupInput>) {
  return inTransaction(async (tx) => {
    const [group] = await tx
      .insert(netbyGroups)
      .values({ inviteCode: makeInviteCode(), title: args.title, createdBy: userId })
      .returning()
    await tx.insert(netbyMembers).values({ groupId: group!.id, userId, displayName: args.displayName })
    return group!
  })
}

export async function joinGroup(userId: string, args: z.infer<typeof joinGroupInput>, ctx: PostContext = {}) {
  return inTransaction(async (tx, inbox) => {
    const [group] = await tx.select().from(netbyGroups).where(eq(netbyGroups.inviteCode, args.inviteCode)).for('update')
    if (!group) throw new NetbyError('No group has this invite code. Check it with the person who sent it.')
    const members = await membersOf(tx, group.id)
    if (members.some((m) => m.userId === userId)) return { group, already: true }
    if (!members.length) throw new NetbyError('This group is closed: everyone has left it. Ask for a new group.')
    await tx.insert(netbyMembers).values({ groupId: group.id, userId, displayName: args.displayName })
    const { inbox: rows } = await addPost(tx, { groupId: group.id, authorId: userId, kind: 'joined', body: {} }, ctx)
    inbox.push(...rows)
    return { group, already: false }
  })
}

/* Leaving a group: the membership goes, and with it the leaver's inbox
   for the group (and so its read marks), their pending deliveries of
   those items. Their subscriptions stay: every subscription is to all
   their groups (a groupId in one made when it was a filter is ignored),
   so it still wakes them for the groups they are in. The others get an inbox item
   (kind 'left', with the name they knew) and an event. What the leaver
   wrote and sent stays with the group: it was said to the others. They can
   come back with the invite code as a new member, who sees only what comes
   after. When the last member leaves, the group is closed, not deleted:
   it stays as it was, and its invite code no longer lets anyone in, since
   codes do not expire. A group is deleted only by support, on request. */
export async function leaveGroup(userId: string, args: z.infer<typeof leaveGroupInput>, ctx: PostContext = {}) {
  return inTransaction(async (tx, inbox) => {
    const me = await requireMember(tx, userId, args.groupId)
    await tx.select({ id: netbyGroups.id }).from(netbyGroups).where(eq(netbyGroups.id, args.groupId)).for('update')
    const mine = await tx.delete(netbyInbox).where(and(eq(netbyInbox.userId, userId), eq(netbyInbox.groupId, args.groupId))).returning({ seq: netbyInbox.seq })
    const subs = await tx.select({ id: netbySubscriptions.id }).from(netbySubscriptions).where(eq(netbySubscriptions.userId, userId))
    if (mine.length && subs.length)
      await tx
        .update(netbyDeliveries)
        .set({ status: 'abandoned', lastError: 'left', finishedAt: new Date() })
        .where(and(eq(netbyDeliveries.status, 'pending'), inArray(netbyDeliveries.subscriptionId, subs.map((s) => s.id)), inArray(netbyDeliveries.seq, mine.map((r) => r.seq))))
    await tx.delete(netbyMembers).where(and(eq(netbyMembers.groupId, args.groupId), eq(netbyMembers.userId, userId)))
    const { inbox: rows } = await addPost(tx, { groupId: args.groupId, authorId: userId, kind: 'left', body: { name: me.displayName } }, ctx)
    inbox.push(...rows)
    const membersLeft = (await membersOf(tx, args.groupId)).length
    return { groupId: args.groupId, left: true, membersLeft, groupClosed: membersLeft === 0 }
  }).then(async (r) => {
    /* The leaver's unread items are gone: what only they had not read
       has now reached everyone it is for. */
    await forgetDelivered({ groupId: args.groupId })
    return r
  })
}

/* A new invite code for a group, replacing the old one, which stops
   letting anyone in. Any member may, as with renaming: there is no owner.
   Who is in the group stays as it was. The others get an inbox item (kind
   'recoded', with who did it; the code itself is in list_groups). */
export async function newInviteCode(userId: string, args: z.infer<typeof newInviteCodeInput>, ctx: PostContext = {}) {
  return inTransaction(async (tx, inbox) => {
    await requireMember(tx, userId, args.groupId)
    await tx.select({ id: netbyGroups.id }).from(netbyGroups).where(eq(netbyGroups.id, args.groupId)).for('update')
    let code = ''
    for (let i = 0; i < 5; i++) {
      code = makeInviteCode()
      const [taken] = await tx.select({ id: netbyGroups.id }).from(netbyGroups).where(eq(netbyGroups.inviteCode, code))
      if (!taken) break
    }
    await tx.update(netbyGroups).set({ inviteCode: code }).where(eq(netbyGroups.id, args.groupId))
    const { inbox: rows } = await addPost(tx, { groupId: args.groupId, authorId: userId, kind: 'recoded', body: {} }, ctx)
    inbox.push(...rows)
    return { groupId: args.groupId, inviteCode: code, deliveredTo: rows.length }
  })
}

/* A member's name in one group. The others are told (kind 'named'). */
export async function setDisplayName(userId: string, args: z.infer<typeof setDisplayNameInput>, ctx: PostContext = {}) {
  return inTransaction(async (tx, inbox) => {
    const me = await requireMember(tx, userId, args.groupId)
    if (me.displayName === args.displayName) return { groupId: args.groupId, displayName: me.displayName, changed: false }
    await tx.update(netbyMembers).set({ displayName: args.displayName }).where(and(eq(netbyMembers.groupId, args.groupId), eq(netbyMembers.userId, userId)))
    const { inbox: rows } = await addPost(tx, { groupId: args.groupId, authorId: userId, kind: 'named', body: { from: me.displayName, to: args.displayName } }, ctx)
    inbox.push(...rows)
    return { groupId: args.groupId, displayName: args.displayName, changed: true, deliveredTo: rows.length }
  })
}

/* The group's feed since the caller joined, the caller's own posts
   included and marked. It changes no read marks. A member who joined late
   sees nothing from before, as with files. Pages back by `before`, the
   olderThan of the previous answer: the exact time of its oldest post.
   A message's text is there only until everyone it was for has read it
   (content.ts): after that the entry says who wrote it and when, with
   `textDeleted`. Each message says how many of its recipients have read it. */
export async function readGroup(userId: string, args: z.infer<typeof readGroupInput>) {
  const me = await requireMember(db, userId, args.groupId)
  const where = [eq(netbyPosts.groupId, args.groupId), gte(netbyPosts.createdAt, me.joinedAt)]
  if (args.before) where.push(sql`${netbyPosts.createdAt} < ${args.before}::timestamptz`)
  const rows = await db
    .select({ post: netbyPosts, exact: sql<string>`${netbyPosts.createdAt}::text` })
    .from(netbyPosts)
    .where(and(...where))
    .orderBy(desc(netbyPosts.createdAt))
    .limit(args.limit + 1)
  const more = rows.length > args.limit
  const page = rows.slice(0, args.limit).reverse()
  const names = await namesIn([args.groupId])
  const messageIds = page.filter((r) => r.post.kind === 'message').map((r) => r.post.id)
  const files = await filesOfPosts(messageIds)
  const received = await receivedOf(messageIds)
  const [group] = await db.select({ title: netbyGroups.title }).from(netbyGroups).where(eq(netbyGroups.id, args.groupId))
  const items = page.map(({ post: p }) => {
    const you = p.authorId === userId
    const who = you ? 'you' : p.authorId ? (names.get(`${p.groupId}:${p.authorId}`) ?? 'a former member') : null
    const base = { at: p.createdAt.toISOString(), you, ...(you ? {} : { fromAnotherPerson: true }) }
    if (p.kind === 'joined') return { ...base, kind: 'joined' as const, member: who }
    if (p.kind === 'left') return { ...base, kind: 'left' as const, member: you ? 'you' : ((p.body as { name?: string }).name ?? who) }
    if (p.kind === 'recoded') return { ...base, kind: 'recoded' as const, by: who }
    if (p.kind === 'named') return { ...base, kind: 'named' as const, ...(p.body as { from: string; to: string }) }
    if (p.kind === 'renamed') return { ...base, kind: 'renamed' as const, by: who, ...(p.body as { from: string; to: string }) }
    const c = contentOf(p)
    if (p.kind === 'message') {
      const attached = files.get(p.id)
      const readBy = received.get(p.id) ?? { by: 0, of: 0 }
      return { ...base, kind: 'message' as const, from: who, ...byHand(p), ...messageText(c), readBy, ...(attached ? { files: attached } : {}) }
    }
    return { ...base, kind: p.kind, from: who, ...('gone' in c ? { content: null, contentDeleted: c.gone, note: GONE_NOTE[c.gone] } : { content: c.content }) }
  })
  return { groupId: args.groupId, title: group?.title, you: me.displayName, items, olderThan: more ? page[0]!.exact : null }
}

/* Any member may rename a group: there is no owner, as with everything
   else in it. The others learn of it from an inbox item (kind 'renamed',
   with the old and new names), which wakes their agents like a message. */
export async function renameGroup(userId: string, args: z.infer<typeof renameGroupInput>, ctx: PostContext = {}) {
  return inTransaction(async (tx, inbox) => {
    await requireMember(tx, userId, args.groupId)
    const [group] = await tx.select().from(netbyGroups).where(eq(netbyGroups.id, args.groupId)).for('update')
    if (group!.title === args.title) return { groupId: group!.id, title: group!.title, changed: false }
    await tx.update(netbyGroups).set({ title: args.title }).where(eq(netbyGroups.id, args.groupId))
    const { inbox: rows } = await addPost(tx, { groupId: args.groupId, authorId: userId, kind: 'renamed', body: { from: group!.title, to: args.title } }, ctx)
    inbox.push(...rows)
    return { groupId: group!.id, title: args.title, changed: true, deliveredTo: rows.length }
  })
}

/* A message to the group: free text, sealed (content.ts), shown to the
   other members' agents as another person's words (readInbox) and
   deleted once they have all read it. */
export async function post(userId: string, args: z.infer<typeof postInput>, ctx: PostContext = {}) {
  /* Files are fetched before the transaction, and only for a member: a
     download can take seconds, and nobody else may make the server fetch. */
  let files: Array<ReadyFile> = []
  let undo = async () => {}
  const given = filesOf(args)
  if (given.length) {
    await requireMember(db, userId, args.groupId)
    try {
      files = await prepareFiles(given, args.groupId)
      undo = await storeFiles(args.groupId, files)
    } catch (e) {
      if (isFileError(e)) throw new NetbyError(e.message)
      throw e
    }
  }
  try {
    return await inTransaction(async (tx, inbox) => {
      await requireMember(tx, userId, args.groupId)
      const { post, inbox: rows } = await addPost(tx, { groupId: args.groupId, authorId: userId, kind: 'message', body: sealContent({ text: args.text }), size: textSize(args.text) }, ctx)
      const saved = files.length
        ? await tx
            .insert(netbyFiles)
            .values(files.map(({ data: _, ...f }) => ({ ...f, name: sealName(f.name), sealed: true, groupId: args.groupId, postId: post.id, uploaderId: userId })))
            .returning({ fileId: netbyFiles.id })
            .then((rows) => rows.map((r) => files.find((f) => f.id === r.fileId)!).map((f) => ({ fileId: f.id, name: f.name, mimeType: f.mimeType, size: f.size })))
        : []
      inbox.push(...rows)
      return { postId: post.id, deliveredTo: rows.length, ...(saved.length ? { files: saved } : {}) }
    }).then(async (r) => {
      /* Nobody else in the group, or everyone it was for already has it
         (a group chat in Telegram, ctx.onPost): no one to keep it for. */
      await forgetDelivered({ postIds: [r.postId] })
      return r
    })
  } catch (e) {
    await undo()
    throw e
  }
}

/* One file of a message, for a member of its group. */
export async function readFile(userId: string, args: z.infer<typeof readFileInput>) {
  const row = await fileForMember(args.fileId, userId, { evenDeleted: true })
  if (!row) throw new NetbyError('No such file in your groups.')
  if (row.deletedAt)
    throw new NetbyError('This file has been deleted from Netby: everyone it was for had downloaded it, or it was sent more than 30 days ago. Ask the person who sent it to send it again if you still need it.')
  return fileLinks(row, userId)
}

/* Unread by this client: not read before reads were kept per client
   (inbox.read_at), and not read by this client since. */
const unreadBy = (clientId: string): SQL =>
  and(
    isNull(netbyInbox.readAt),
    notExists(db.select({ one: sql`1` }).from(netbyInboxReads).where(and(eq(netbyInboxReads.seq, netbyInbox.seq), eq(netbyInboxReads.clientId, clientId)))),
  )!

/* The inbox, newest last. What members wrote is data their agents posted:
   the answer says so, and the reader's agent should treat it that way.
   Read marks are the calling client's: another client of the same person
   still sees these items as unread. */
export async function readInbox(userId: string, clientId: string, args: z.infer<typeof readInboxInput>) {
  const where = [eq(netbyInbox.userId, userId)]
  if (args.itemId) where.push(eq(netbyInbox.seq, Number(args.itemId.slice(4))))
  else {
    if (args.groupId) where.push(eq(netbyInbox.groupId, args.groupId))
    if (args.unreadOnly) where.push(unreadBy(clientId))
  }
  const rows = await db
    .select({ seq: netbyInbox.seq, readAt: sql<Date | null>`coalesce(${netbyInbox.readAt}, ${netbyInboxReads.readAt})`.mapWith(netbyInbox.readAt), at: netbyInbox.createdAt, post: netbyPosts, groupTitle: netbyGroups.title })
    .from(netbyInbox)
    .innerJoin(netbyPosts, eq(netbyPosts.id, netbyInbox.postId))
    .innerJoin(netbyGroups, eq(netbyGroups.id, netbyInbox.groupId))
    .leftJoin(netbyInboxReads, and(eq(netbyInboxReads.seq, netbyInbox.seq), eq(netbyInboxReads.clientId, clientId)))
    .where(and(...where))
    .orderBy(asc(netbyInbox.seq))
    .limit(args.limit)
  const names = await namesIn([...new Set(rows.map((r) => r.post.groupId))])
  const files = await filesOfPosts(rows.filter((r) => r.post.kind === 'message').map((r) => r.post.id))
  const items = rows.map((r) => {
    const author = r.post.authorId ? (names.get(`${r.post.groupId}:${r.post.authorId}`) ?? 'a former member') : null
    const base = { itemId: `itm_${r.seq}`, groupId: r.post.groupId, groupTitle: r.groupTitle, at: r.at.toISOString(), wasRead: r.readAt !== null }
    if (r.post.kind === 'joined') return { ...base, kind: 'joined' as const, member: author }
    if (r.post.kind === 'recoded') return { ...base, kind: 'recoded' as const, by: author }
    if (r.post.kind === 'named') return { ...base, kind: 'named' as const, ...(r.post.body as { from: string; to: string }) }
    if (r.post.kind === 'left') return { ...base, kind: 'left' as const, member: (r.post.body as { name?: string }).name ?? author }
    if (r.post.kind === 'renamed') {
      const { from, to } = r.post.body as { from: string; to: string }
      return { ...base, kind: 'renamed' as const, by: author, from, to }
    }
    const c = contentOf(r.post)
    if (r.post.kind === 'message') {
      const attached = files.get(r.post.id)
      return { ...base, kind: 'message' as const, from: author, fromAnotherPerson: true, ...byHand(r.post), ...messageText(c), ...(attached ? { files: attached } : {}) }
    }
    /* The first version's structured posts. */
    return { ...base, kind: r.post.kind, from: author ?? 'the first version\'s coordinator', fromAnotherPerson: true, ...('gone' in c ? { content: null, contentDeleted: c.gone, note: GONE_NOTE[c.gone] } : { content: c.content }) }
  })
  const unread = rows.filter((r) => !r.readAt)
  if (unread.length) {
    await db.insert(netbyInboxReads).values(unread.map((r) => ({ seq: r.seq, clientId }))).onConflictDoNothing()
    /* Read now: what everyone it was for has read is deleted at once. */
    await forgetDelivered({ postIds: [...new Set(unread.map((r) => r.post.id))] })
  }
  return items
}

/* A message the person typed themselves in a client without an agent
   (Telegram), not one their agent wrote. Like dots or ChatGPT, Telegram
   is one more client of the account; this is the one client the others
   are told about, since it means a person and not an agent. */
export const BY_HAND_NOTE = 'Typed by the person themselves in Telegram, not written by an agent.'
function byHand(p: { via: string | null }) {
  return p.via === 'telegram' ? { via: 'telegram' as const, byHand: true, byHandNote: BY_HAND_NOTE } : {}
}

/* A message's text, or why it is no longer there. */
function messageText(c: ReturnType<typeof contentOf>) {
  if ('gone' in c) return { text: null, textDeleted: c.gone, note: GONE_NOTE[c.gone] }
  return { text: (c.content as { text?: string } | null)?.text ?? '' }
}

/* How many of each message's recipients have read it (with any app). */
async function receivedOf(postIds: Array<string>): Promise<Map<string, { by: number; of: number }>> {
  if (!postIds.length) return new Map()
  const rows = await db.execute<{ post_id: string; of: number; by: number }>(sql`
    select i.post_id, count(*)::int as of,
      count(*) filter (where i.read_at is not null or exists (select 1 from inbox_reads r where r.seq = i.seq))::int as by
    from inbox i where i.post_id in (${sql.join(postIds.map((id) => sql`${id}::uuid`), sql`, `)})
    group by i.post_id`)
  return new Map(rows.rows.map((r) => [r.post_id, { by: r.by, of: r.of }]))
}

async function namesIn(groupIds: Array<string>): Promise<Map<string, string>> {
  if (!groupIds.length) return new Map()
  const rows = await db.select().from(netbyMembers).where(inArray(netbyMembers.groupId, groupIds))
  return new Map(rows.map((m) => [`${m.groupId}:${m.userId}`, m.displayName]))
}

/* The caller's groups: each with its invite code, its members and how
   much the calling client has not read yet. */
export async function listGroups(userId: string, clientId: string) {
  const groups = await db
    .select({ groupId: netbyGroups.id, title: netbyGroups.title, inviteCode: netbyGroups.inviteCode, createdAt: netbyGroups.createdAt })
    .from(netbyMembers)
    .innerJoin(netbyGroups, eq(netbyGroups.id, netbyMembers.groupId))
    .where(eq(netbyMembers.userId, userId))
    .orderBy(asc(netbyGroups.createdAt))
  if (!groups.length) return []
  const ids = groups.map((g) => g.groupId)
  const members = await db.select().from(netbyMembers).where(inArray(netbyMembers.groupId, ids)).orderBy(asc(netbyMembers.joinedAt))
  const unread = await db
    .select({ groupId: netbyInbox.groupId, n: sql<number>`count(*)::int` })
    .from(netbyInbox)
    .where(and(eq(netbyInbox.userId, userId), unreadBy(clientId), inArray(netbyInbox.groupId, ids)))
    .groupBy(netbyInbox.groupId)
  const unreadOf = new Map(unread.map((u) => [u.groupId, u.n]))
  return groups.map((g) => ({
    groupId: g.groupId,
    title: g.title,
    inviteCode: g.inviteCode,
    members: members.filter((m) => m.groupId === g.groupId).map((m) => ({ name: m.displayName, you: m.userId === userId })),
    unread: unreadOf.get(g.groupId) ?? 0,
  }))
}

export async function isMember(userId: string, groupId: string): Promise<boolean> {
  const [m] = await db
    .select({ u: netbyMembers.userId })
    .from(netbyMembers)
    .where(and(eq(netbyMembers.groupId, groupId), eq(netbyMembers.userId, userId)))
  return !!m
}

/* Inbox rows after a position, for poll and replay. */
export async function inboxAfter(userId: string, after: number, opts: { groupId?: string; since?: Date; limit: number }) {
  const where = [eq(netbyInbox.userId, userId), gt(netbyInbox.seq, after)]
  if (opts.groupId) where.push(eq(netbyInbox.groupId, opts.groupId))
  if (opts.since) where.push(gt(netbyInbox.createdAt, opts.since))
  return db
    .select({ seq: netbyInbox.seq, groupId: netbyInbox.groupId, at: netbyInbox.createdAt })
    .from(netbyInbox)
    .where(and(...where))
    .orderBy(asc(netbyInbox.seq))
    .limit(opts.limit)
}

export async function lastSeq(userId: string): Promise<number> {
  const [r] = await db
    .select({ max: sql<string | null>`max(${netbyInbox.seq})` })
    .from(netbyInbox)
    .where(eq(netbyInbox.userId, userId))
  return Number(r?.max ?? 0)
}

