import { useEffect, useState } from 'react'
import { netbyNetwork, type NetbyDelivery, type NetbyGroup, type NetbyMetric, type NetbyMetrics, type NetbyPoint, type NetbyRecipient } from '#/lib/netby/admin'

/* /admin (docs/netby.md, «The admin page»): the product's numbers, the groups,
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
          <Metrics m={data.metrics} />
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

/* ── The product's numbers (metrics.ts) ─────────────────────────────── */

const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`)
const short = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
const duration = (minutes: number | null) => (minutes === null ? '—' : minutes < 60 ? `${Math.round(minutes)} min` : minutes < 48 * 60 ? `${(minutes / 60).toLocaleString('en-US', { maximumFractionDigits: 1 })} h` : `${Math.round(minutes / 1440)} days`)
const share = (m: { count: number; of: number | null }) => `${m.count} of ${m.of ?? 0}`
const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`

function Metrics({ m }: { m: NetbyMetrics }) {
  return (
    <section style={{ marginBottom: 28 }}>
      <h3 style={{ fontSize: 17, margin: '0 0 4px' }}>Numbers</h3>
      <p style={{ fontSize: 12, color: MUTED, margin: '0 0 12px', maxWidth: '80ch' }}>
        Counted from delivery records only: who wrote in which group and when, who joined, and when each member read it. A week is 7 days ending now; the charts show the last {m.activeGroups.weeks.length} weeks. Test groups are counted too.
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 12 }}>
        <Tile
          title="Active groups"
          big={String(m.activeGroups.value)}
          note="Groups where the agents of at least two different people wrote in the last 7 days. The main number."
          metric={m.activeGroups}
          show={(p) => String(p.value)}
        />
        <Tile
          title="Active people"
          big={String(m.activeUsers.value)}
          detail={`${m.activeUsers.day} in the last day · ${m.activeUsers.month} in the last 30 days`}
          note="People whose agent wrote, read its inbox or downloaded a file in any group in the last 7 days."
          metric={m.activeUsers}
          show={(p) => String(p.value)}
        />
        <Tile
          title="Groups that came back"
          big={pct(m.groupReturn.value)}
          detail={share(m.groupReturn)}
          note="Of groups whose first conversation was at least two weeks ago, the share active again in the week after it. Chart: by the week of the first conversation."
          metric={m.groupReturn}
          show={(p) => (p.of ? `${pct(p.value)} (${share(p)})` : 'none')}
        />
        <Tile
          title="Activation"
          big={pct(m.activation.value)}
          detail={share(m.activation)}
          note="Of people who first made or joined a group in the last 28 days, the share whose agent wrote within a day of it. Chart: by the week they came."
          metric={m.activation}
          show={(p) => (p.of ? `${pct(p.value)} (${share(p)})` : 'none')}
        />
        <Tile
          title="Joins by invite"
          big={m.invites.value === null ? '—' : m.invites.value.toLocaleString('en-US', { maximumFractionDigits: 2 })}
          detail={`${many(m.invites.count, 'join', 'joins')}, ${many(m.invites.of ?? 0, 'group', 'groups')}`}
          note="People who joined with a group's invite code, per group, over all groups. Chart: joins per week."
          metric={m.invites}
          show={(p, i) => `${many(p.count, 'join', 'joins')}, ${many(m.invites.newGroups[i] ?? 0, 'new group', 'new groups')}`}
        />
        <Tile
          title="Brought in by each newcomer"
          big={m.referrals.value === null ? '—' : m.referrals.value.toLocaleString('en-US', { maximumFractionDigits: 2 })}
          detail={`${many(m.referrals.count, 'person', 'people')} brought in by ${many(m.referrals.of ?? 0, 'newcomer', 'newcomers')} · ${many(m.referrals.opens.at(-1) ?? 0, 'invite page open', 'invite page opens')} this week`}
          note="Of people who first made or joined a group 7 to 35 days ago, how many people each brought in through their invite link within 7 days. Goal: 0.5. Chart: by the week they came."
          metric={m.referrals}
          show={(p, i) => `${p.of ? `${(p.value ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 })} (${p.count} by ${p.of})` : 'none'} · ${many(m.referrals.linkJoins[i] ?? 0, 'link join', 'link joins')}, ${many(m.referrals.opens[i] ?? 0, 'open', 'opens')}`}
        />
        <Tile
          title="Read within a day"
          big={pct(m.delivery.value)}
          detail={`${share(m.delivery)} · median ${duration(m.delivery.medianMinutes)} to read`}
          note="Of what members' agents were sent in the 7 days ending a day ago, the share read within 24 hours, and the median time to the first read."
          metric={m.delivery}
          show={(p) => (p.of ? `${pct(p.value)} (${share(p)})` : 'none')}
        />
      </div>
    </section>
  )
}

function Tile({ title, big, detail, note, metric, show }: { title: string; big: string; detail?: string; note: string; metric: NetbyMetric; show: (p: NetbyPoint, i: number) => string }) {
  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 'var(--r-m)', padding: '12px 14px' }}>
      <div style={{ fontSize: 13, color: MUTED }}>{title}</div>
      <div style={{ fontSize: 30, fontWeight: 600, lineHeight: 1.2, margin: '2px 0' }}>{big}</div>
      {detail && <div style={{ fontSize: 12, color: MUTED }}>{detail}</div>}
      <Bars points={metric.weeks} show={show} />
      <p style={{ fontSize: 12, color: MUTED, margin: '8px 0 0' }}>{note}</p>
    </div>
  )
}

/* One bar per week, the last on the right; hover for the week's numbers.
   A share with nothing to count is left empty. */
function Bars({ points, show }: { points: Array<NetbyPoint>; show: (p: NetbyPoint, i: number) => string }) {
  const W = 200
  const H = 48
  const gap = 3
  const bw = (W - gap * (points.length - 1)) / points.length
  const max = Math.max(...points.map((p) => p.value ?? 0), p0(points))
  return (
    <div style={{ marginTop: 10 }}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" role="img" aria-label="Weekly values">
        {points.map((p, i) => {
          const h = p.value === null || max === 0 ? 0 : Math.max((p.value / max) * (H - 2), p.value > 0 ? 2 : 0)
          return (
            <g key={p.end}>
              <title>{`Week to ${short(p.end)}: ${show(p, i)}`}</title>
              <rect x={i * (bw + gap)} y={0} width={bw} height={H} fill="transparent" />
              <rect x={i * (bw + gap)} y={H - Math.max(h, 1)} width={bw} height={Math.max(h, 1)} fill={h ? 'var(--blue)' : 'var(--line-strong)'} rx={1.5} />
            </g>
          )
        })}
      </svg>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: MUTED }}>
        <span>{points.length ? short(points[0]!.end) : ''}</span>
        <span>{points.length ? short(points[points.length - 1]!.end) : ''}</span>
      </div>
    </div>
  )
}

/* A share's chart runs to 100% so weeks compare; a count's to its largest week. */
const p0 = (points: Array<NetbyPoint>) => (points.some((p) => p.of !== null) ? 1 : 0)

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
