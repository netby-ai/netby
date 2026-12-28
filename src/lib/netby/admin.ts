import { createServerFn } from '@tanstack/react-start'
import { events } from '#/db/schema'
import { db } from '#/db/index'
import { userNames } from '#/lib/auth/user-names'
import { requireStaff } from '#/lib/auth/staff'
import { metricsOf, type NetbyMetrics } from './metrics'
import { networkOf, type NetbyNetwork } from './network'
import { funnelOf, sourcesOf, type DayRow, type SourceRow } from './sources'

/* The server function behind /admin. What it reads is in
   network.ts, metrics.ts and sources.ts, which only this handler calls, so the client
   bundle gets the call and none of the database code. */

export type { NetbyDelivery, NetbyGroup, NetbyNetwork, NetbyPost, NetbyRecipient, NetbySubscriptionRow } from './network'
export type { NetbyMetric, NetbyMetrics, NetbyPoint } from './metrics'
export type { DayRow, SourceRow } from './sources'

export const netbyNetwork = createServerFn().handler(async (): Promise<NetbyNetwork & { metrics: NetbyMetrics; sources: Array<SourceRow>; days: Array<DayRow> }> => {
  const { userId } = await requireStaff()
  await db.insert(events).values({ actorType: 'user', actorId: userId, type: 'admin.viewed', payload: {} })
  const [network, metrics, sources, days] = await Promise.all([networkOf(userNames), metricsOf(), sourcesOf(), funnelOf()])
  return { ...network, metrics, sources, days }
})
