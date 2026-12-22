import { createServerFn } from '@tanstack/react-start'
import { events } from '#/db/schema'
import { db } from '#/db/index'
import { userNames } from '#/lib/auth/user-names'
import { requireStaff } from '#/lib/auth/staff'
import { metricsOf, type NetbyMetrics } from './metrics'
import { networkOf, type NetbyNetwork } from './network'

/* The server function behind /admin. What it reads is in
   network.ts and metrics.ts, which only this handler calls, so the client
   bundle gets the call and none of the database code. */

export type { NetbyDelivery, NetbyGroup, NetbyNetwork, NetbyPost, NetbyRecipient, NetbySubscriptionRow } from './network'
export type { NetbyMetric, NetbyMetrics, NetbyPoint } from './metrics'

export const netbyNetwork = createServerFn().handler(async (): Promise<NetbyNetwork & { metrics: NetbyMetrics }> => {
  const { userId } = await requireStaff()
  await db.insert(events).values({ actorType: 'user', actorId: userId, type: 'admin.viewed', payload: {} })
  const [network, metrics] = await Promise.all([networkOf(userNames), metricsOf()])
  return { ...network, metrics }
})
