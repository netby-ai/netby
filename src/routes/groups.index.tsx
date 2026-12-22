import { createFileRoute } from '@tanstack/react-router'
import { GroupsView } from '#/components/Account'
import { Site } from '#/components/Site'
import { myGroups, myTelegram } from '#/lib/account/groups'

/* The signed-in person's groups and the steps to connect an assistant.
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
  return (
    <Site nav="account">
      <div className="page">
        <GroupsView groups={groups} telegram={telegram} />
      </div>
    </Site>
  )
}
