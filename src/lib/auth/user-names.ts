import { clerkClient } from '@clerk/tanstack-react-start/server'

/* Server only: called from a server function's handler
   (src/lib/netby/admin.ts), never exported from a file a component imports,
   or Clerk's server client goes into the browser's bundle. */
export async function userNames(ids: Array<string | null>) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))]
  const names = new Map<string, string>()
  if (wanted.length === 0) return names
  const client = await clerkClient()
  const { data } = await client.users
    .getUserList({ userId: wanted, limit: wanted.length })
    .catch(() => ({ data: [] }))
  for (const u of data) {
    const name = [u.firstName, u.lastName].filter(Boolean).join(' ')
    const email = u.primaryEmailAddress?.emailAddress ?? u.emailAddresses[0]?.emailAddress
    names.set(u.id, email ? (name ? `${name} · ${email}` : email) : name || u.id)
  }
  return names
}
