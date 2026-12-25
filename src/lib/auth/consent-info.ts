import { createServerFn } from '@tanstack/react-start'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '#/db'
import { oauthClients } from '#/db/schema'

/* What the consent page says about the app asking to connect: the name
   its own metadata gives, and the host it will send the person back to.
   The MCP specification asks the page to show that host. */
export const consentInfo = createServerFn()
  .inputValidator((input: unknown) => z.object({ clientId: z.string().max(2048), redirectUri: z.string().max(2048) }).parse(input))
  .handler(async ({ data }) => {
    const [client] = await db.select({ name: oauthClients.name }).from(oauthClients).where(eq(oauthClients.clientId, data.clientId)).limit(1)
    let host: string | null = null
    try {
      host = new URL(data.redirectUri).host
    } catch {
      host = null
    }
    return { name: client?.name ?? null, host }
  })
