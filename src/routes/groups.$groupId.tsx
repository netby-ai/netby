import { createFileRoute, isRedirect, useRouter } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { GroupView } from '#/components/Account'
import { Site } from '#/components/Site'
import { deleteMyGroup, myGroup, sendToMyGroup, type GroupItem } from '#/lib/account/groups'

/* One of the signed-in person's groups: its conversation since they
   joined, fifty entries at a time, a box to write to it (browser.ts) and
   the person's invite link. A group they are not in reads as not
   found, the same as one that does not exist. Someone signed out is sent
   to sign in and back here: the links in Netby's emails open this page,
   often on a phone that is not signed in. */
export const Route = createFileRoute('/groups/$groupId')({
  head: () => ({ meta: [{ title: 'Group | Netby' }] }),
  loader: ({ params }) =>
    myGroup({ data: { groupId: params.groupId } }).catch((e: unknown) => {
      if (isRedirect(e)) throw e
      return { found: false as const }
    }),
  component: Group,
})

function Group() {
  const router = useRouter()
  const page = Route.useLoaderData()
  const { groupId } = Route.useParams()
  const [items, setItems] = useState<Array<GroupItem>>(page.found ? page.items : [])
  const [olderThan, setOlderThan] = useState(page.found ? page.olderThan : null)
  const [loading, setLoading] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const remove = async () => {
    if (deleting || !confirming) return
    setDeleting(true)
    setDeleteError('')
    try {
      const result = await deleteMyGroup({ data: { groupId, confirm: true } })
      if (!result.deleted) { setDeleteError(result.error ?? 'Could not delete this group.'); return }
      await router.invalidate()
      await router.navigate({ to: '/groups' })
    } catch {
      setDeleteError('Could not confirm deletion. Refresh the group list before trying again.')
    } finally { setDeleting(false) }
  }
  useEffect(() => {
    setItems(page.found ? page.items : [])
    setOlderThan(page.found ? page.olderThan : null)
    setConfirming(false)
    setDeleteError('')
  }, [page])
  /* A message typed here; then the page is read again, so it shows. */
  const send = async (text: string): Promise<string | null> => {
    const r = await sendToMyGroup({ data: { groupId, text } })
    if (!r.sent) return r.error ?? 'Your message was not sent.'
    await router.invalidate()
    return null
  }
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
        <>
          <GroupView groupId={groupId} title={page.title} you={page.you} items={items} myAgents={page.myAgents} inviteLink={page.inviteLink} alone={page.alone} send={send} older={olderThan ? older : undefined} loadingOlder={loading} />
          {page.canDelete && (
            <section aria-label="Delete group">
              {confirming ? (
                <>
                  <h2>Delete {page.title} for everyone?</h2>
                  <p>This permanently removes the group, invite code, messages and files from Netby for every member. Copies they already received remain. This cannot be undone.</p>
                  <button type="button" className="btn btn-danger" disabled={deleting} onClick={remove}>{deleting ? 'Deleting' : 'Permanently delete group'}</button>{' '}
                  <button type="button" className="btn" disabled={deleting} onClick={() => { setConfirming(false); setDeleteError('') }}>Cancel</button>
                </>
              ) : <button type="button" className="btn" onClick={() => setConfirming(true)}>Delete group</button>}
              {deleteError && <p className="notice notice-error" role="alert">{deleteError}</p>}
            </section>
          )}
        </>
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
