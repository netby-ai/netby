import { createFileRoute } from '@tanstack/react-router'
import { AdminPage } from '#/components/AdminPage'
import { Site } from '#/components/Site'
import { staffGate } from '#/lib/auth/staff-gate'

/* Staff only (src/lib/auth/staff.ts): the groups, what members wrote and
   every webhook delivery. docs/netby.md, «The admin page». */
export const Route = createFileRoute('/admin')({
  head: () => ({ meta: [{ title: 'Admin | Netby' }] }),
  loader: () => staffGate(),
  component: () => (
    <Site nav="account">
      <div className="page page-wide">
        <AdminPage />
      </div>
    </Site>
  ),
})
