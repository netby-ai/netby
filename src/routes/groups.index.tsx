import { createFileRoute, useRouter } from '@tanstack/react-router'
import { GroupsView } from '#/components/Account'
import { Site } from '#/components/Site'
import { createMyGroup, myGroups, myTelegram } from '#/lib/account/groups'

/* The signed-in person's groups, a form to start one in the browser, and
   the steps to connect an assistant.
   Someone signed out is sent to sign in and back here. */
export const Route = createFileRoute('/groups/')({
  head: () => ({ meta: [{ title: 'Your groups | Netby' }] }),
  loader: async () => {
    const [groups, telegram] = await Promise.all([myGroups(), myTelegram()])
    return { groups, telegram }
  },
  component: Groups,
})

function Groups() {
  const { groups, telegram } = Route.useLoaderData()
  const router = useRouter()
  /* A new group opens on its own page, which shows its invite link first. */
  const create = async (title: string): Promise<string | null> => {
    const r = await createMyGroup({ data: { title } })
    if ('error' in r) return r.error
    await router.navigate({ to: '/groups/$groupId', params: { groupId: r.groupId } })
    return null
  }
  return (
    <Site nav="account">
      <div className="page">
        <GroupsView groups={groups} telegram={telegram} create={create} />
      </div>
    </Site>
  )
}
