import { sql } from 'drizzle-orm'
import { bigint, boolean, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'

/* Netby: people connect their own agents to /mcp and write to
   their group; each message wakes the other members' agents with MCP
   Events. docs/netby.md. The principal is a Netby account (auth_users); there are no
   organisations. */

/* What staff did, for the record: each opening of /admin is a row. */
export const events = pgTable('events', {
  id: uuid().defaultRandom().primaryKey(),
  actorType: text('actor_type').$type<'user' | 'system'>().notNull(),
  actorId: text('actor_id'),
  type: text().notNull(),
  payload: jsonb(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

export const netbyGroups = pgTable('groups', {
  id: uuid().defaultRandom().primaryKey(),
  inviteCode: text('invite_code').notNull().unique(),
  title: text().notNull(),
  createdBy: text('created_by').notNull(),
  /* Set on a person's "My agents" space: the group only they are in,
     where their own apps (dots, Claude, Telegram...) write to each other
     (store.ts, docs/netby.md «My agents»). One per account. Its invite
     code lets nobody in. */
  personalOf: text('personal_of').unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

/* The group is already inaccessible and its rows deleted. Keep only its
   storage prefix until the content worker has removed every remaining object.
   No FK: the job has to survive deletion of the group and storage failures. */
export const netbyGroupPurges = pgTable('group_purges', {
  groupId: uuid('group_id').primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

export const netbyMembers = pgTable(
  'members',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => netbyGroups.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    displayName: text('display_name').notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
    /* Who brought them in: the member whose invite link they opened
       (invite.ts), when the link carried one. Null for the creator, a
       bare code and everyone before 2026-12-25. Counts invites on /admin. */
    invitedBy: text('invited_by'),
    /* How they joined: with an agent, in Telegram or in the browser. Null
       for the creator and everyone before 2026-12-25. */
    joinedVia: text('joined_via').$type<'agent' | 'telegram' | 'web'>(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] }), index('members_user_idx').on(t.userId)],
)

/* Everything said in a group: a member joining, and messages, which are
   free text a member's agent wrote. Posts of the first version (input,
   proposal, approval, plan, and the coordinator's, with a null author)
   stay readable.

   What a member wrote (a message's text, a first-version post's content)
   is kept sealed, `body` = { sealed }, and only until every member it was
   for has read it, or 30 days at most; then `body` becomes {} and
   `content_deleted_at` is set (content.ts). What stays is who wrote it,
   to whom (the inbox rows), when, when it was delivered and its size.
   The other kinds (joined, named...) keep their small plain body. */
export const netbyPosts = pgTable(
  'posts',
  {
    id: uuid().defaultRandom().primaryKey(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => netbyGroups.id, { onDelete: 'cascade' }),
    /* Null only on the first version's coordinator posts. */
    authorId: text('author_id'),
    kind: text().$type<'joined' | 'left' | 'named' | 'recoded' | 'renamed' | 'message' | 'input' | 'proposal' | 'approval' | 'plan'>().notNull(),
    body: jsonb().notNull(),
    /* The text's length in UTF-8 bytes, for a message; kept after the text goes. */
    size: integer(),
    /* The client a person wrote it with when it was not their agent:
       'telegram' for a message typed by hand in Telegram (telegram/),
       'web' for one typed on the group's page on netby.ai.
       Null for what an agent wrote. Agents are shown it, so they can tell
       a person's own words from another agent's. */
    via: text().$type<'telegram' | 'web'>(),
    /* The app that wrote it, for a message: the OAuth client of the token
       (an agent) or 'telegram'. Shown only in My agents, where all the
       writers are the same person and the app is what tells them apart;
       never to other members. Null before 2026-12-24. */
    clientId: text('client_id'),
    /* When the last member it was for read it; null while someone has not. */
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    /* When the content was deleted: once delivered, or 30 days after it was sent. */
    contentDeletedAt: timestamp('content_deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('posts_group_idx').on(t.groupId, t.createdAt),
    index('posts_content_kept_idx').on(t.createdAt).where(sql`content_deleted_at is null`),
  ],
)

/* One row per post per member it is for. `seq` is the event's position:
   the cursor of every subscription is a seq of its owner's inbox. */
export const netbyInbox = pgTable(
  'inbox',
  {
    seq: bigint({ mode: 'number' }).generatedAlwaysAsIdentity().primaryKey(),
    userId: text('user_id').notNull(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => netbyGroups.id, { onDelete: 'cascade' }),
    postId: uuid('post_id')
      .notNull()
      .references(() => netbyPosts.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
  },
  (t) => [index('inbox_user_idx').on(t.userId, t.seq)],
)

/* Which of a person's clients (ChatGPT, Claude, Copilot: the OAuth client
   of the token) has read an inbox item. Each client has its own unread, so
   two agents on one account do not take each other's items. An item whose
   `inbox.read_at` is set was read before reads were kept per client, and
   counts as read for every client. */
export const netbyInboxReads = pgTable(
  'inbox_reads',
  {
    seq: bigint({ mode: 'number' })
      .notNull()
      .references(() => netbyInbox.seq, { onDelete: 'cascade' }),
    clientId: text('client_id').notNull(),
    readAt: timestamp('read_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.seq, t.clientId] })],
)

/* Which apps a person has connected to Netby (the OAuth client of the
   token), and when each last called it: written when a token is first
   accepted, about once a minute while an app is in use (auth.ts). A
   message in My agents waits for every app used in the last 30 days.
   Ids and times only. */
export const netbyApps = pgTable(
  'apps',
  {
    userId: text('user_id').notNull(),
    clientId: text('client_id').notNull(),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.clientId] })],
)

/* A webhook subscription (events/subscribe). The id is derived from the
   key (user, url, name, arguments), so a refresh finds the same row. */
export const netbySubscriptions = pgTable(
  'subscriptions',
  {
    id: text().primaryKey(),
    userId: text('user_id').notNull(),
    /* The OAuth client that subscribed, set on every subscribe or refresh;
       null on a row made before it was kept. */
    clientId: text('client_id'),
    url: text().notNull(),
    name: text().notNull(),
    arguments: jsonb().notNull(),
    /* The client's whsec_ secret, sealed. The previous one is kept for a
       few minutes after a rotation, and deliveries are signed with both. */
    secretSealed: text('secret_sealed').notNull(),
    previousSecretSealed: text('previous_secret_sealed'),
    previousSecretUntil: timestamp('previous_secret_until', { withTimezone: true }),
    refreshBefore: timestamp('refresh_before', { withTimezone: true }).notNull(),
    /* The lifetime the client asked for (ttlMs) and was granted; null
       when it gave none, and then each call of its app renews the
       subscription (subscriptions.ts). */
    ttlMs: bigint('ttl_ms', { mode: 'number' }),
    lastDeliveryAt: timestamp('last_delivery_at', { withTimezone: true }),
    lastError: text('last_error'),
    failedSince: timestamp('failed_since', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('subscriptions_user_idx').on(t.userId)],
)

/* Callback URLs that answered the verification challenge, per user. */
export const netbyEndpoints = pgTable(
  'endpoints',
  {
    userId: text('user_id').notNull(),
    url: text().notNull(),
    verifiedUntil: timestamp('verified_until', { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.url] })],
)

/* The outbox: one row per event per subscription (or a control envelope).
   Tried at once by the request that made it, retried by the worker. The
   body is written on the first attempt and kept, so retries send the same
   bytes under the same webhook-id. */
export const netbyDeliveries = pgTable(
  'deliveries',
  {
    id: uuid().defaultRandom().primaryKey(),
    /* Not a foreign key: a delivery outlives its subscription (an
       unsubscribe, one pruned a week after it lapsed, or one dropped after
       its deliveries kept failing), so the admin page
       still shows what was sent. events/unsubscribe deletes the pending
       ones; delivery.ts abandons any whose subscription is gone. */
    subscriptionId: text('subscription_id').notNull(),
    webhookId: text('webhook_id').notNull(),
    /* The inbox item delivered; null for a control envelope. */
    seq: bigint({ mode: 'number' }),
    body: text(),
    status: text().$type<'pending' | 'delivered' | 'abandoned'>().notNull().default('pending'),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).defaultNow().notNull(),
    lastError: text('last_error'),
    /* When it was delivered or abandoned: for the admin page. */
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('deliveries_due_idx').on(t.status, t.nextAttemptAt), index('deliveries_sub_idx').on(t.subscriptionId, t.status, t.seq)],
)

/* Files sent with a message (files.ts). The row is what the file is; the
   bytes are in Cloudflare R2 under files/<group_id>/<id> (storage.ts),
   sealed with the server's key when `sealed`. A file belongs to its post
   and its group, and only the group's members read it. The bytes are
   deleted once every member it was for has downloaded it, or 30 days
   after it was sent (content.ts): then `deleted_at` is set and the name
   and hash are blanked; the type and size stay. Deleting a group's rows
   does not delete its objects: whatever deletes a group must delete
   files/<group_id>/ too. */
export const netbyFiles = pgTable(
  'files',
  {
    id: uuid().defaultRandom().primaryKey(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => netbyGroups.id, { onDelete: 'cascade' }),
    postId: uuid('post_id')
      .notNull()
      .references(() => netbyPosts.id, { onDelete: 'cascade' }),
    uploaderId: text('uploader_id').notNull(),
    name: text().notNull(),
    mimeType: text('mime_type').notNull(),
    size: integer().notNull(),
    sha256: text().notNull(),
    /* The object in the store is sealed (false only for a file sent
       before files were sealed, until the sweep seals it). */
    sealed: boolean().notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('files_group_idx').on(t.groupId), index('files_post_idx').on(t.postId)],
)

/* Who has downloaded a file, by the agent's link or the person's
   confirmation page: what decides that a file was delivered. */
export const netbyFileDownloads = pgTable(
  'file_downloads',
  {
    fileId: uuid('file_id')
      .notNull()
      .references(() => netbyFiles.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    downloadedAt: timestamp('downloaded_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.fileId, t.userId] })],
)

/* Telegram, a client people use by hand (src/lib/netby/telegram/,
   docs/netby.md «Telegram»). None of these tables holds what anyone wrote:
   messages pass through on their way to or from Telegram, sealed in
   `posts` like any other. */

/* A Telegram account using Netby. `user_id` is the Netby account it acts
   for: `telegram:<id>` until it is linked to an account people sign in to
   on netby.ai, then that account's id. `current_group_id` is where a plain
   message in the private chat goes. A link waits in `pending_user_id`
   until the person confirms it in Telegram. */
export const telegramAccounts = pgTable('telegram_accounts', {
  telegramUserId: bigint('telegram_user_id', { mode: 'number' }).primaryKey(),
  userId: text('user_id').notNull().unique(),
  currentGroupId: uuid('current_group_id').references(() => netbyGroups.id, { onDelete: 'set null' }),
  pendingUserId: text('pending_user_id'),
  pendingUntil: timestamp('pending_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

/* A Telegram group chat that is a Netby group: what is posted in the
   group goes into the chat, and people write to the group from it. */
export const telegramChats = pgTable('telegram_chats', {
  chatId: bigint('chat_id', { mode: 'number' }).primaryKey(),
  groupId: uuid('group_id')
    .notNull()
    .unique()
    .references(() => netbyGroups.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

/* Telegram chats that get the server's alerts (src/lib/netby/alerts.ts,
   docs/netby.md «Alerts»): turned on in the chat with /alerts by a staff
   account, off with /alerts off or when the bot leaves the chat. */
export const telegramAlertChats = pgTable('telegram_alert_chats', {
  chatId: bigint('chat_id', { mode: 'number' }).primaryKey(),
  addedBy: text('added_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

/* People who wrote to Netby from a group chat: what goes into the chat
   reaches them there, so they get no copy in their private chat. */
export const telegramChatMembers = pgTable(
  'telegram_chat_members',
  {
    chatId: bigint('chat_id', { mode: 'number' })
      .notNull()
      .references(() => telegramChats.chatId, { onDelete: 'cascade', onUpdate: 'cascade' }),
    telegramUserId: bigint('telegram_user_id', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.chatId, t.telegramUserId] })],
)

/* Which Netby group and post a message the bot sent belongs to, so a
   reply to it goes to that group. Ids only; kept 30 days. */
export const telegramMessages = pgTable(
  'telegram_messages',
  {
    chatId: bigint('chat_id', { mode: 'number' }).notNull(),
    messageId: bigint('message_id', { mode: 'number' }).notNull(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => netbyGroups.id, { onDelete: 'cascade' }),
    postId: uuid('post_id').references(() => netbyPosts.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.chatId, t.messageId] }), index('telegram_messages_post_idx').on(t.postId)],
)

/* The outbox to Telegram: one row per post per chat (a person's private
   chat or a group chat). `seqs` are the inbox rows it delivers, marked
   read for the app 'telegram' once it is sent. No text is stored here:
   it is opened from the post at the moment it is sent. A post someone
   wrote in a group chat gets a row already 'sent' for that chat, so it is
   not sent back to it. */
export const telegramSends = pgTable(
  'telegram_sends',
  {
    id: uuid().defaultRandom().primaryKey(),
    postId: uuid('post_id')
      .notNull()
      .references(() => netbyPosts.id, { onDelete: 'cascade' }),
    chatId: bigint('chat_id', { mode: 'number' }).notNull(),
    seqs: bigint({ mode: 'number' }).array().notNull().default(sql`'{}'::bigint[]`),
    status: text().$type<'pending' | 'sent' | 'abandoned'>().notNull().default('pending'),
    attempts: integer().notNull().default(0),
    /* Progress, so a retry does not send twice what already went. */
    messageId: bigint('message_id', { mode: 'number' }),
    filesSent: integer('files_sent').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).defaultNow().notNull(),
    lastError: text('last_error'),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('telegram_sends_due_idx').on(t.status, t.nextAttemptAt)],
)

/* Telegram updates already handled: it sends one again when an answer was
   slow. Ids only; kept a day. */
export const telegramUpdates = pgTable('telegram_updates', {
  updateId: bigint('update_id', { mode: 'number' }).primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})
/* How many times a group's invite page (/join/<code>, invite.ts) was opened
   each day, link previews left out. A count only: no address, no browser,
   no account. Goes with the group. */
export const inviteOpens = pgTable(
  'invite_opens',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => netbyGroups.id, { onDelete: 'cascade' }),
    day: date().notNull(),
    opens: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.day] })],
)

/* How many browsers first arrived through a marked link
   (netby.ai/?from=<mark>, sources.ts) each day: counted once per browser,
   when the mark's cookie is set. A count only: no address, no browser, no
   account. */
export const sourceVisits = pgTable(
  'source_visits',
  {
    source: text().notNull(),
    day: date().notNull(),
    visits: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.source, t.day] })],
)

/* The email that tells someone who uses Netby only in the browser that a
   group has a new message (notices.ts): when the last one was sent and
   when they last opened the group's page, so they get one per group until
   they look. No text of any message. Goes with the group. */
export const webNotices = pgTable(
  'web_notices',
  {
    userId: text('user_id').notNull(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => netbyGroups.id, { onDelete: 'cascade' }),
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    seenAt: timestamp('seen_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.groupId] })],
)

/* The email that tells someone a message in a group reached none of their
   apps within 10 minutes (missed.ts): when the last one about that group
   was sent, so there is at most one per group every 6 hours. No text of
   any message. Goes with the group. */
export const missedNotices = pgTable(
  'missed_notices',
  {
    userId: text('user_id').notNull(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => netbyGroups.id, { onDelete: 'cascade' }),
    notifiedAt: timestamp('notified_at', { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.groupId] })],
)

/* Emails a person asked not to get, by kind ('missed': the note above),
   from the link at the bottom of the email (/unsubscribe). */
/* The one email to someone in no group with anyone yet, a day or two
   after they signed up (src/lib/netby/welcome.ts): one row per person,
   so it goes once. */
export const welcomeNotices = pgTable('welcome_notices', {
  userId: text('user_id').primaryKey(),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull(),
})

/* The one email to a group's creator a day after they started a shared
   group nobody else has joined (src/lib/netby/teammate.ts): one row per
   group, so it goes once, and who it went to, so a person gets at most one
   a week however many groups they start. Goes with the group. */
export const inviteNotices = pgTable(
  'invite_notices',
  {
    groupId: uuid('group_id')
      .primaryKey()
      .references(() => netbyGroups.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('invite_notices_user_idx').on(t.userId, t.sentAt)],
)

/* What a person's agent reported to the Netby team with report_to_netby
   (src/lib/netby/reports.ts, docs/netby.md «Reports»): a problem or an
   idea, written for the team, so kept (unlike members' messages) for 180
   days, and sent to the staff's Telegram alert chats. sent_at is set once
   it reached Telegram; attempts counts the tries. */
export const netbyReports = pgTable(
  'reports',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: text('user_id').notNull(),
    clientId: text('client_id'),
    kind: text().$type<'bug' | 'idea' | 'other'>().notNull(),
    summary: text().notNull(),
    details: text(),
    agent: text(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    attempts: integer().default(0).notNull(),
  },
  (t) => [index('reports_user_idx').on(t.userId, t.createdAt), index('reports_sent_idx').on(t.sentAt)],
)

export const emailOptOuts = pgTable(
  'email_opt_outs',
  {
    userId: text('user_id').notNull(),
    kind: text().$type<'missed'>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind] })],
)

export * from './auth-schema'
