import { createServerFn } from '@tanstack/react-start'
import { events } from '#/db/schema'
import { db } from '#/db/index'
import { userNames } from '#/lib/auth/user-names'
import { requireStaff } from '#/lib/auth/staff'
import { networkOf, type NetbyNetwork } from './network'

/* The server function behind /admin. What it reads is in
   network.ts, which only this handler calls, so the client bundle gets
   the call and none of the database code. */

export type { NetbyDelivery, NetbyGroup, NetbyNetwork, NetbyPost, NetbyRecipient, NetbySubscriptionRow } from './network'

export const netbyNetwork = createServerFn().handler(async (): Promise<NetbyNetwork> => {
  const { userId } = await requireStaff()
  await db.insert(events).values({ actorType: 'user', actorId: userId, type: 'admin.viewed', payload: {} })
  return networkOf(userNames)
})
