import { useEffect, useState } from 'react'
import { netbyNetwork, type NetbyDelivery, type NetbyGroup, type NetbyRecipient } from '#/lib/netby/admin'

/* /admin (docs/netby.md, «The admin page»): the groups,
   what members wrote to each other, who it reached, and the webhooks that
   tried to wake them. Read only. */

const MUTED = 'color-mix(in srgb,var(--color-text) 55%,transparent)'
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })

type Data = Awaited<ReturnType<typeof netbyNetwork>>

export function AdminPage() {
  const [data, setData] = useState<Data | null>(null)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(false)

  const load = () => {
    setLoading(true)
    setFailed(false)
    netbyNetwork()
      .then(setData)
      .catch(() => setFailed(true))
      .finally(() => setLoading(false))
  }
  useEffect(load, [])

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <h1 style={{ fontSize: 24, margin: '0 0 6px' }}>Netby</h1>
        <p style={{ fontSize: 13, color: MUTED, maxWidth: '70ch', margin: '0 0 10px' }}>
          Groups: what members write to each other, whom it reached, and how each webhook delivery ended. Every view is recorded in the event log.
        </p>
        <button type="button" className="btn" onClick={load} disabled={loading}>
          {loading ? 'Loading' : 'Refresh'}
        </button>
      </div>
      {failed ? <Note text="It did not load. Refresh the page." /> : !data ? <Note text="Loading." /> : <NetbyView data={data} />}
    </>
  )
}

/* The data drawn; apart from the loader so it can be looked at with
   sample data. */
export function NetbyView({ data }: { data: Data }) {
  return (
        <>
          <h3 style={{ fontSize: 17, margin: '0 0 8px' }}>Event subscriptions</h3>
          {data.subscriptions.length === 0 ? (
            <Note text="No app has subscribed to inbox.received." />
          ) : (
            <div style={{ overflowX: 'auto', marginBottom: 24 }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Host</th>
                    <th>Arguments</th>
                    <th>Created</th>
                    <th>Valid until</th>
                    <th>Last delivery</th>
                    <th>Error</th>
                  </tr>
                </thead>
                <tbody>
                  {data.subscriptions.map((s) => (
                    <tr key={s.id} style={s.live ? undefined : { color: MUTED }}>
                      <td>
                        {s.account ?? s.userId}
                        <div style={{ fontSize: 11, color: MUTED }}>{s.id}</div>
                      </td>
                      <td>{s.host}</td>
                      <td style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: 12 }}>{s.arguments}</td>
                      <td>{when(s.createdAt)}</td>
                      <td>
                        {when(s.refreshBefore)}
                        {!s.live && ' (expired)'}
                      </td>
                      <td>{s.lastDeliveryAt ? when(s.lastDeliveryAt) : '—'}</td>
                      <td>{s.lastError ? `${s.lastError}${s.failedSince ? `, since ${when(s.failedSince)}` : ''}` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h3 style={{ fontSize: 17, margin: '0 0 8px' }}>Groups</h3>
          {data.groups.length === 0 ? <Note text="No groups yet." /> : data.groups.map((g, i) => <Group key={g.id} group={g} open={i === 0} />)}
        </>
  )
}

function Group({ group: g, open }: { group: NetbyGroup; open: boolean }) {
  const messages = g.posts.filter((p) => p.kind === 'message').length
  return (
    <details open={open} style={{ border: '1px solid var(--color-divider)', padding: '10px 14px', marginBottom: 12 }}>
      <summary style={{ cursor: 'pointer', fontSize: 15 }}>
        <strong>{g.title}</strong>
        <span style={{ color: MUTED, fontSize: 13 }}>
          {' '}
          · {g.members.length} members · {messages} messages · code {g.inviteCode} · created {when(g.createdAt)}
        </span>
      </summary>
      <p style={{ fontSize: 13, margin: '10px 0' }}>
        {g.members.map((m, i) => (
          <span key={m.userId}>
            {i > 0 && ', '}
            <strong>{m.name}</strong>
            <span style={{ color: MUTED }}> ({m.account ?? m.userId})</span>
          </span>
        ))}
      </p>
      {g.more && <p style={{ fontSize: 12, color: MUTED }}>Showing the last 300 entries.</p>}
      {g.posts.length === 0 ? (
        <Note text="Nothing has been written in this group yet." />
      ) : (
        <ol style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {g.posts.map((p) => (
            <li key={p.id} style={{ borderTop: '1px solid var(--color-divider)', padding: '8px 0' }}>
              <div style={{ fontSize: 12, color: MUTED }}>
                {when(p.at)} · <strong style={{ color: 'var(--color-text)' }}>{p.author}</strong>
                {p.kind === 'joined' ? ' joined the group' : p.kind !== 'message' ? ` · ${p.kind}` : ''}
              </div>
              {(p.size !== null || p.contentDeletedAt) && (
                <div style={{ fontSize: 13, margin: '4px 0', color: MUTED }}>
                  {p.size !== null ? `${p.size} bytes` : 'Content'}
                  {p.deliveredAt ? ` · delivered ${when(p.deliveredAt)}` : ''}
                  {p.contentDeletedAt ? ` · deleted ${when(p.contentDeletedAt)}${p.deliveredAt ? '' : ' after 30 days'}` : ' · kept until everyone reads it'}
                </div>
              )}
              {p.files.length > 0 && (
                <div style={{ fontSize: 13, margin: '4px 0', color: MUTED }}>
                  Files: {p.files.map((f) => `${f.mimeType} (${Math.max(1, Math.round(f.size / 1024))} KB${f.deleted ? ', deleted' : ''})`).join(', ')}
                </div>
              )}
              {p.content !== null && (
                <div style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: 12, margin: '4px 0', overflowWrap: 'anywhere' }}>{p.content}</div>
              )}
              <ul style={{ listStyle: 'none', padding: 0, margin: '4px 0 0', fontSize: 12 }}>
                {p.recipients.map((r) => (
                  <Recipient key={r.itemId} r={r} postAt={p.at} />
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </details>
  )
}

function Recipient({ r, postAt }: { r: NetbyRecipient; postAt: string }) {
  return (
    <li style={{ margin: '2px 0' }}>
      → {r.name} <span style={{ color: MUTED }}>({r.itemId})</span> · {r.readAt ? `read ${when(r.readAt)}` : 'unread'} ·{' '}
      {r.deliveries.length === 0 ? <span style={{ color: MUTED }}>no webhook</span> : r.deliveries.map((d, i) => <Delivery key={i} d={d} postAt={postAt} />)}
    </li>
  )
}

/* Seconds from the message to the receiver's answer: how long a member
   waited to be woken. */
const after = (from: string, to: string) => {
  const ms = new Date(to).getTime() - new Date(from).getTime()
  return ms < 1000 ? `${Math.max(ms, 0)} ms` : `${(ms / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })} s`
}

function Delivery({ d, postAt }: { d: NetbyDelivery; postAt: string }) {
  const tries = `${d.attempts} ${d.attempts === 1 ? 'attempt' : 'attempts'}`
  const text =
    d.status === 'delivered'
      ? `delivered${d.finishedAt ? ` after ${after(postAt, d.finishedAt)}` : ''}, ${tries}`
      : d.status === 'abandoned'
        ? `not delivered: ${d.lastError ?? '?'}, ${tries}`
        : `queued${d.lastError ? `, last error ${d.lastError}` : ''}${d.nextAttemptAt ? `, retry ${when(d.nextAttemptAt)}` : ''}`
  const color = d.status === 'delivered' ? 'var(--color-accent-800)' : d.status === 'abandoned' ? 'var(--flag)' : MUTED
  return (
    <span title={`${d.subscriptionId}, queued ${when(d.queuedAt)}`} style={{ color, marginRight: 8 }}>
      {text}
    </span>
  )
}

function Note({ text }: { text: string }) {
  return <p style={{ fontSize: 13, color: MUTED, border: '1px dashed var(--color-divider)', padding: 18, margin: '0 0 16px' }}>{text}</p>
}
