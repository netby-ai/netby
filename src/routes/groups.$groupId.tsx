import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { GroupView } from '#/components/Account'
import { Site } from '#/components/Site'
import { myGroup, type GroupItem } from '#/lib/account/groups'

/* One of the signed-in person's groups: its conversation since they
   joined, fifty entries at a time. A group they are not in reads as not
   found, the same as one that does not exist. */
export const Route = createFileRoute('/groups/$groupId')({
  head: () => ({ meta: [{ title: 'Group | Netby' }] }),
  loader: ({ params }) => myGroup({ data: { groupId: params.groupId } }).catch(() => ({ found: false as const })),
  component: Group,
})

function Group() {
  const page = Route.useLoaderData()
  const { groupId } = Route.useParams()
  const [items, setItems] = useState<Array<GroupItem>>(page.found ? page.items : [])
  const [olderThan, setOlderThan] = useState(page.found ? page.olderThan : null)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    setItems(page.found ? page.items : [])
    setOlderThan(page.found ? page.olderThan : null)
  }, [page])
  const older = () => {
    if (!olderThan) return
    setLoading(true)
    myGroup({ data: { groupId, before: olderThan } })
      .then((p) => {
        if (!p.found) return
        setItems((now) => [...p.items, ...now])
        setOlderThan(p.olderThan)
      })
      .finally(() => setLoading(false))
  }
  return (
    <Site nav="account">
      <div className="page">
      {page.found ? (
        <GroupView title={page.title} you={page.you} items={items} older={olderThan ? older : undefined} loadingOlder={loading} />
      ) : (
        <>
          <h1>Group not found</h1>
          <p>You are not in this group, or it does not exist.</p>
        </>
      )}
      </div>
    </Site>
  )
}
