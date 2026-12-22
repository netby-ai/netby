import { auth } from '@clerk/tanstack-react-start/server'
import { createFileRoute } from '@tanstack/react-router'
import { sign, verify } from '#/lib/seal'
import { netbyResourceUrl, sealKey } from '#/lib/netby/config'
import { recordDownload } from '#/lib/netby/content'
import { fileBytes, fileForConfirmation } from '#/lib/netby/files'
import { serveFileConfirmation } from '#/lib/netby/file-confirmation'

async function fileRequest(request: Request, id: string) {
  const key = `file-confirmation:${sealKey()}`
  return serveFileConfirmation(request, id, {
    origin: netbyResourceUrl().origin,
    browserUser: async () => {
      const { isAuthenticated, userId } = await auth()
      return isAuthenticated ? userId : null
    },
    find: fileForConfirmation,
    read: fileBytes,
    downloaded: recordDownload,
    approve: (fileId, userId) => sign(key, { fileId, userId, expires: Date.now() + 15 * 60_000 }),
    approved: (token, fileId, userId) => {
      const p = verify<{ fileId: string; userId: string; expires: number }>(key, token)
      return !!p && p.fileId === fileId && p.userId === userId && p.expires > Date.now()
    },
  })
}

export const Route = createFileRoute('/files/$id')({
  server: {
    handlers: {
      GET: ({ request, params }) => fileRequest(request, params.id),
      POST: ({ request, params }) => fileRequest(request, params.id),
    },
  },
})
