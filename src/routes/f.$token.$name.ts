import { createFileRoute } from '@tanstack/react-router'
import { sealKey } from '#/lib/netby/config'
import { recordDownload } from '#/lib/netby/content'
import { fileBytes, fileForMember } from '#/lib/netby/files'
import { serveAgentDownload } from '#/lib/netby/file-download'

/* The link read_file gives an agent: src/lib/netby/file-download.ts. The
   last segment is the file's name, for tools that name a download after
   the URL; only the token counts. */
const serve = (request: Request, token: string) =>
  serveAgentDownload(request, token, {
    key: `file-download:${sealKey()}`,
    now: Date.now,
    find: fileForMember,
    read: fileBytes,
    downloaded: recordDownload,
    log: (line) => console.log(line),
  })

export const Route = createFileRoute('/f/$token/$name')({
  server: {
    handlers: {
      GET: ({ request, params }) => serve(request, params.token),
      HEAD: ({ request, params }) => serve(request, params.token),
    },
  },
})
