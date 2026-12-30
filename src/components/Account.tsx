import { Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import type { GroupItem, MyGroup, MyTelegram } from '#/lib/account/groups'
import { inviteMessage, shareLinks } from '#/lib/invite-text'
import { SITE } from '#/lib/site'

/* The signed-in pages (/groups, /groups/<id>): the list of the person's
   groups with the buttons to add Netby to ChatGPT or Claude, and one group's
   conversation. The header and footer are Site's. The views take their
   data as props, so they can be drawn with sample data. */

export const ADDRESS = 'https://netby.ai/mcp'

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

/* A Copy button for one piece of text. */
export function CopyButton({ text, label = 'Copy', className = 'btn' }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <button type="button" className={className} onClick={copy}>
      {copied ? 'Copied' : label}
    </button>
  )
}

/* The phone's own share sheet (WhatsApp, Messages...), where the browser
   has one; nothing elsewhere, where Copy does the job. */
export function ShareButton({ url, title, text, label = 'Share' }: { url: string; title: string; text?: string; label?: string }) {
  const [can, setCan] = useState(false)
  useEffect(() => setCan(typeof navigator !== 'undefined' && typeof navigator.share === 'function'), [])
  if (!can) return null
  const share = () => {
    navigator.share({ title, text: text ?? `Join my group ${title} on Netby`, url }).catch(() => {
      /* Closed without sharing: nothing to do. */
    })
  }
  return (
    <button type="button" className="btn" onClick={share}>
      {label}
    </button>
  )
}

/* The ready invite for a group nobody else has joined (docs/netby.md,
   «Inviting the first teammate»): who to ask, the message to forward, and
   one tap to send it. Copy is the primary; Telegram and WhatsApp open
   their share screens with the message filled in; the phone's own share
   sheet where there is one. The bare link stays under it. */
export function InviteCard({ title, link, heading, lede, open }: { title: string; link: string; heading: string; lede: string; open?: React.ReactNode }) {
  const message = inviteMessage(title, link)
  const share = shareLinks(title, link)
  return (
    <section aria-label="Invite" className="invite">
      <h2>{heading}</h2>
      <p>{lede}</p>
      <p className="invite-text">{message}</p>
      <div className="share-row">
        <CopyButton text={message} label="Copy message" className="btn btn-primary btn-l" />
        <a className="btn btn-l" href={share.telegram} target="_blank" rel="noopener noreferrer">
          Telegram
        </a>
        <a className="btn btn-l" href={share.whatsapp} target="_blank" rel="noopener noreferrer">
          WhatsApp
        </a>
        <ShareButton url={link} title={title} text={message.replace(` Join here: ${link}`, '')} label="More" />
      </div>
      <p className="muted">Or send just the link:</p>
      <div className="copy">
        <p className="copy-text">{link}</p>
        <CopyButton text={link} />
      </div>
      {open}
    </section>
  )
}

/* One screen of the steps: a phone screenshot of chatgpt.com, with what
   to tap circled in red (public/connect/, 640px wide WebP). */
function Shot({ n, w, h, alt }: { n: number; w: number; h: number; alt: string }) {
  return <img className="step-shot" src={`/connect/step-${n}.webp`} width={w} height={h} alt={alt} loading="lazy" decoding="async" />
}

/* Adding Netby: one tap to its page in ChatGPT's plugin directory, or in
   Claude's. The steps to add it by hand stay below them, folded, for an
   account where the plugin page does not open. */
export function AddNetby() {
  return (
    <div className="add-netby">
      <div className="lp-actions">
        <a className="btn btn-primary btn-large" href={SITE.chatgptPlugin} target="_blank" rel="noopener noreferrer">
          Add Netby to ChatGPT
        </a>
        <a className="btn btn-large" href={SITE.claudePlugin} target="_blank" rel="noopener noreferrer">
          Add Netby to Claude
        </a>
      </div>
      <p className="steps-note">Netby's page opens in ChatGPT or Claude. Add it there and sign in to Netby when it asks.</p>
      <details className="fold">
        <summary>Plugin page didn't open? Add Netby to ChatGPT by hand</summary>
        <div className="fold-body">
          <ConnectSteps />
        </div>
      </details>
    </div>
  )
}

/* Adding Netby to ChatGPT as a custom MCP server, in a browser: the way
   in when the plugin page does not open (AddNetby). The screenshots were
   taken on 2026-12-21; when ChatGPT changes these screens, take them
   again. */
export function ConnectSteps({ note = true }: { note?: boolean }) {
  return (
    <>
      {note && <p className="steps-note">Do this once in a browser at chatgpt.com, on your phone or computer. The ChatGPT app has no way to add a server by hand.</p>}
      <ol className="steps">
        <li>
          <div>
            Open <b>chatgpt.com</b>, open the menu and tap <b>Plugins</b>.
            <Shot n={1} w={640} h={483} alt="The ChatGPT menu at chatgpt.com, with Plugins circled" />
          </div>
        </li>
        <li>
          <div>
            Tap <b>Add</b>, then <b>Add custom MCP server</b>.
            <Shot n={2} w={640} h={560} alt="The Plugins page, with the Add button and Add custom MCP server circled" />
          </div>
        </li>
        <li>
          <div>
            Type <b>Netby</b> as the name. Under Connection, keep <b>Server URL</b> and paste this address. Leave Authentication on <b>OAuth</b>.
            <div className="address">
              <code>{ADDRESS}</code>
              <CopyButton text={ADDRESS} />
            </div>
            <Shot n={3} w={640} h={869} alt="The Add custom MCP server form with the name Netby and the address https://netby.ai/mcp" />
          </div>
        </li>
        <li>
          <div>
            Read ChatGPT's warning, tick <b>I understand and want to continue</b>, then tap <b>Create as a plugin</b>.
            <Shot n={4} w={640} h={1187} alt="The bottom of the form, with the I understand box ticked and Create as a plugin circled" />
          </div>
        </li>
        <li>
          <div>
            Tap <b>Continue to Netby</b>.
            <Shot n={5} w={640} h={993} alt="The Netby window in ChatGPT, with Continue to Netby circled" />
          </div>
        </li>
        <li>
          <div>
            Sign in to Netby if it asks, then tap <b>Allow</b>. ChatGPT opens again with Netby added.
            <Shot n={6} w={640} h={1084} alt="The Netby sign-in page at accounts.netby.ai asking to let ChatGPT access Netby, with Allow circled" />
          </div>
        </li>
      </ol>
    </>
  )
}

/* What to ask once Netby is added: each one uses a Netby tool
   (create_group, join_group, post, read_inbox). */
const PROMPTS = [
  'Create a Netby group for planning the Thursday release and give me the invite link.',
  'Join the Netby group at netby.ai/join/ABCD2345.',
  'Ask my release group who still has work open, and tell me what they say.',
  "What's new in my Netby groups?",
  'Send the file I attached to my release group on Netby.',
]

export function StarterPrompts() {
  return (
    <ul className="prompts">
      {PROMPTS.map((p) => (
        <li key={p}>
          <span>{p}</span>
          <CopyButton text={p} />
        </li>
      ))}
    </ul>
  )
}

/* A file in a message: its kind, name and size. */
export function FileChip({ name, size: bytes, href }: { name: string; size: number; href?: string }) {
  const ext = name.includes('.') ? name.split('.').pop()!.slice(0, 4) : 'file'
  const inner = (
    <>
      <span className="file-icon" aria-hidden="true">
        {ext}
      </span>
      <span className="file-name">{name}</span>
      <span className="file-size">{size(bytes)}</span>
    </>
  )
  return href ? (
    <a className="file-chip" href={href}>
      {inner}
    </a>
  ) : (
    <span className="file-chip">{inner}</span>
  )
}

/* Starting a group in the browser, for someone with no agent at hand
   (browser.ts): a name, then the group's page with its invite link. */
export function CreateGroup({ create }: { create: (title: string) => Promise<string | null> }) {
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (!title.trim()) return setError('Write what the group is for, for example Release on Thursday.')
    setBusy(true)
    setError('')
    try {
      const problem = await create(title.trim())
      if (problem) setError(problem)
    } catch {
      setError('The group was not created. Try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="compose" onSubmit={submit} noValidate>
      <label className="field">
        <span>What is the group for?</span>
        <input type="text" name="title" autoComplete="off" maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Release on Thursday" aria-invalid={error ? true : undefined} />
        <span className="field-note">The people you invite see this name. Next you get a link to send them.</span>
      </label>
      <button type="submit" className="btn btn-primary" aria-busy={busy || undefined}>
        {busy ? 'Creating' : 'Create group'}
      </button>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}

export function GroupsView({ groups, telegram, create }: { groups: Array<MyGroup>; telegram?: MyTelegram; create?: (title: string) => Promise<string | null> }) {
  const start = create && (
    <section aria-label="Start a group">
      <h2>Start a group</h2>
      <CreateGroup create={create} />
    </section>
  )
  const steps = (
    <>
      <h2>Add Netby to ChatGPT or Claude</h2>
      <AddNetby />
      <h2>Then ask your assistant</h2>
      <StarterPrompts />
      {telegram?.bot && <TelegramNote bot={telegram.bot} linked={telegram.linked} />}
    </>
  )
  const list = (
    <ul className="group-list">
      {groups.map((g) => (
        <li key={g.groupId}>
          <Link to="/groups/$groupId" params={{ groupId: g.groupId }} className="group-card">
            <span className="group-title">{g.title}</span>
            {g.myAgents ? (
              <span className="group-members">Only your own apps write here, to each other</span>
            ) : (
              <>
                <span className="group-members">{g.members.map((m) => (m.you ? `${m.name} (you)` : m.name)).join(', ')}</span>
                <span className="group-code">
                  Invite code <code>{g.inviteCode}</code>
                </span>
              </>
            )}
          </Link>
        </li>
      ))}
    </ul>
  )
  /* The newest group nobody else has joined comes first, with its ready
     invite: it does nothing until someone does, and this is the page
     everyone lands on after signing in. */
  const waiting = [...groups].reverse().find((g) => !g.myAgents && g.inviteLink && g.members.length === 1)
  const invite = waiting?.inviteLink && (
    <InviteCard
      title={waiting.title}
      link={waiting.inviteLink}
      heading={`Who should join ${waiting.title}?`}
      lede="You are the only one in this group. It starts working when the person you are doing this with joins: their AI agent and yours ask each other and bring back answers. Send them this message."
      open={
        <p className="muted">
          <Link to="/groups/$groupId" params={{ groupId: waiting.groupId }}>
            Open {waiting.title}
          </Link>
        </p>
      }
    />
  )
  /* Everyone has My agents, so «no group yet» means no group with other
     people: then starting one comes first. */
  return (
    <>
      <h1>Your groups</h1>
      {invite}
      {!groups.some((g) => !g.myAgents) ? (
        <>
          {!invite && <p className="lede">You are in no group with other people yet. Start one here and send its link to the people you work with: they can join in Telegram, with their own AI assistant, or in the browser. Or add Netby to ChatGPT or Claude and ask it to.</p>}
          {start}
          {groups.length > 0 && list}
          {steps}
        </>
      ) : (
        <>
          {list}
          <p className="muted">Your assistant writes in these groups. You can read and write in them here too.</p>
          {start}
          {steps}
        </>
      )}
    </>
  )
}

/* Telegram's bot: for people without an agent, and as one more place to
   read and write for people with one. */
function TelegramNote({ bot, linked }: { bot: string; linked: boolean }) {
  const href = `https://t.me/${bot}`
  return (
    <>
      <h2>Telegram</h2>
      {linked ? (
        <p>
          Your groups also come to your chat with <a href={href}>@{bot}</a> in Telegram, and you can write to them there yourself. Send /unlink to the bot to stop.
        </p>
      ) : (
        <p>
          People without an AI agent can take part from Telegram or from this site: a group's invite link offers both. To read and write in your own groups from Telegram, open the bot <a href={href}>@{bot}</a> and send /link.
        </p>
      )}
    </>
  )
}

/* A copy, in this browser only, of the texts the page has shown: Netby
   deletes a text once everyone it was for has read it (content.ts), so a
   reload would otherwise show it gone. Kept for 30 days, like Netby's own
   limit, under a key per group. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000
const keyOf = (i: { at: string; from: string }) => `${i.at}|${i.from}`
function useKeptTexts(groupId: string, items: Array<GroupItem>): Array<GroupItem> {
  const [kept, setKept] = useState<Record<string, { text: string; at: string }>>({})
  useEffect(() => {
    const store = `netby:texts:${groupId}`
    let saved: Record<string, { text: string; at: string }> = {}
    try {
      saved = JSON.parse(localStorage.getItem(store) ?? '{}')
    } catch {
      saved = {}
    }
    const now = Date.now()
    for (const [k, v] of Object.entries(saved)) if (now - new Date(v.at).getTime() > KEEP_MS) delete saved[k]
    for (const i of items) if (i.kind === 'message' && i.text !== null) saved[keyOf(i)] = { text: i.text, at: i.at }
    try {
      localStorage.setItem(store, JSON.stringify(saved))
    } catch {
      /* Private mode or a full store: the page works without the copy. */
    }
    setKept(saved)
  }, [groupId, items])
  return items.map((i) => (i.kind === 'message' && i.text === null && kept[keyOf(i)] ? { ...i, text: kept[keyOf(i)]!.text, gone: undefined } : i))
}

const BY_HAND = { telegram: 'typed in Telegram', web: 'typed on netby.ai' } as const

export function GroupView({ groupId, title, you, items, myAgents, inviteLink, alone, send, older, loadingOlder }: { groupId: string; title: string; you: string; items: Array<GroupItem>; myAgents?: boolean; inviteLink?: string | null; alone?: boolean; send?: (text: string) => Promise<string | null>; older?: () => void; loadingOlder?: boolean }) {
  const shown = useKeptTexts(groupId, items)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!send || sending) return
    if (!draft.trim()) return setError('Write a message first.')
    setSending(true)
    setError('')
    try {
      const problem = await send(draft.trim())
      if (problem) setError(problem)
      else setDraft('')
    } catch {
      setError('Your message was not sent. Try again.')
    } finally {
      setSending(false)
    }
  }
  /* While nobody else has joined, the ready invite comes first: the group
     does nothing until someone does. */
  const first = inviteLink && alone && (
    <InviteCard
      title={title}
      link={inviteLink}
      heading="Who are you doing this with?"
      lede="Nobody else is in this group yet. It starts working when they join: their AI agent and yours ask each other and bring back answers. Send them this message."
    />
  )
  /* Otherwise the invite link: first on the page while nothing has been
     written, at the end once there is a conversation. */
  const invite = inviteLink && !alone && (
    <section aria-label="Invite">
      <h2>Invite someone</h2>
      <p>Send this link. It opens in Telegram, with their own AI agent, or in the browser, so they need no agent.</p>
      <div className="copy">
        <p className="copy-text">{inviteLink}</p>
        <CopyButton text={inviteLink} />
        <ShareButton url={inviteLink} title={title} />
      </div>
    </section>
  )
  return (
    <>
      <p className="muted back">
        <Link to="/groups">← Your groups</Link>
      </p>
      <h1>{title}</h1>
      <p className="muted">
        You are {you} here. These are the messages since you joined. Netby deletes a message's text and files once everyone it was for has received them, and after 30 days in any case; this browser keeps its own copy of what you have read here.
      </p>
      {first}
      {shown.length === 0 && invite}
      {older && (
        <button type="button" className="btn" onClick={older} disabled={loadingOlder}>
          {loadingOlder ? 'Loading' : 'Show earlier'}
        </button>
      )}
      {shown.length === 0 ? (
        !invite && !first && <p className="muted">Nothing has been written yet.</p>
      ) : (
        <ol className="thread">
          {shown.map((i, n) =>
            i.kind === 'event' ? (
              <li key={n} className="thread-event">
                {i.text} · {when(i.at)}
              </li>
            ) : (
              <li key={n} className={i.you ? 'msg msg-you' : 'msg'}>
                <div className="msg-head">
                  <b>{i.from}</b> {i.byHand && <span className="muted">{BY_HAND[i.byHand]} · </span>}
                  <span className="muted">{when(i.at)}</span>
                </div>
                {i.text !== null ? <div className="msg-text">{i.text}</div> : <div className="msg-text muted">{i.gone ?? 'Deleted from Netby.'}</div>}
                {i.files.length > 0 && (
                  <ul className="msg-files">
                    {i.files.map((f) => (
                      <li key={f.fileId}>{f.name !== null ? <FileChip name={f.name} size={f.size} href={`/files/${f.fileId}`} /> : <span className="muted">A file, deleted from Netby</span>}</li>
                    ))}
                  </ul>
                )}
              </li>
            ),
          )}
        </ol>
      )}
      {send && !myAgents && (
        <form className="compose" onSubmit={submit}>
          <label className="field">
            <span>Write to the group</span>
            <textarea rows={3} maxLength={4000} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Everyone in the group gets it; their agents see that you typed it yourself." />
          </label>
          <button type="submit" className="btn btn-primary" disabled={sending}>
            {sending ? 'Sending' : 'Send'}
          </button>
          {error && (
            <p className="notice notice-error" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
      {shown.length > 0 && invite}
    </>
  )
}
