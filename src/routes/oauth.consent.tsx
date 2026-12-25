import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { Site } from '#/components/Site'
import { consentInfo } from '#/lib/auth/consent-info'

/* The consent page of Netby's authorization server: an app (ChatGPT,
   Claude...) asks to connect to the person's Netby account. Allow sends
   them back to the app with the code; Cancel sends the app a refusal. The
   page names the app as its own metadata does and the host they go back
   to, as the MCP specification asks. The signed request is in the address;
   it is sent back as it is. */

export const Route = createFileRoute('/oauth/consent')({
  head: () => ({ meta: [{ title: 'Connect an app | Netby' }] }),
  component: ConsentPage,
})

function ConsentPage() {
  const [info, setInfo] = useState<{ name: string | null; host: string | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    consentInfo({ data: { clientId: q.get('client_id') ?? '', redirectUri: q.get('redirect_uri') ?? '' } })
      .then(setInfo)
      .catch(() => setInfo({ name: null, host: null }))
  }, [])

  async function answer(accept: boolean) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/auth/oauth2/consent', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ accept, oauth_query: window.location.search.slice(1) }),
      })
      const body = (await res.json().catch(() => null)) as { url?: string } | null
      if (!res.ok || !body?.url) throw new Error('refused')
      window.location.href = body.url
    } catch {
      setBusy(false)
      setError('This request has expired or was already answered. Start connecting again from the app.')
    }
  }

  const app = info?.name ?? 'An app'
  return (
    <Site nav="none">
      <div className="center">
        <div className="card stack">
          <h1 className="card-title">Connect {app} to Netby?</h1>
          <p className="card-lede">
            {app} will be able to use Netby as you: read and post in your groups, create and join groups, and read files sent to you.
          </p>
          {info?.host && (
            <p className="muted">
              You will go back to <strong>{info.host}</strong>.
            </p>
          )}
          <div className="stack-s">
            <button type="button" className="btn btn-primary btn-l btn-block" disabled={busy || !info} onClick={() => answer(true)}>
              Allow
            </button>
            <button type="button" className="btn btn-l btn-block" disabled={busy || !info} onClick={() => answer(false)}>
              Cancel
            </button>
          </div>
          {error && <p className="notice notice-error" role="alert">{error}</p>}
        </div>
      </div>
    </Site>
  )
}
