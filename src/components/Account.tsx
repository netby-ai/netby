import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import type { GroupItem, MyGroup, MyTelegram } from '#/lib/account/groups'

/* The signed-in pages (/groups, /groups/<id>): the list of the person's
   groups with the steps to add Netby to ChatGPT, and one group's
   conversation. The header and footer are Site's. The views take their
   data as props, so they can be drawn with sample data. */

export const ADDRESS = 'https://netby.ai/mcp'

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

/* A Copy button for one piece of text. */
export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <button type="button" className="btn" onClick={copy}>
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

/* One screen of the steps: a phone screenshot of chatgpt.com, with what
   to tap circled in red (public/connect/, 640px wide WebP). */
function Shot({ n, w, h, alt }: { n: number; w: number; h: number; alt: string }) {
  return <img className="step-shot" src={`/connect/step-${n}.webp`} width={w} height={h} alt={alt} loading="lazy" decoding="async" />
}

/* Adding Netby to ChatGPT as a custom MCP server, in a browser, until the
   plugin is in ChatGPT's directory. The screenshots were taken on
   2026-12-21; when ChatGPT changes these screens, take them again. */
export function ConnectSteps() {
  return (
    <>
      <p className="steps-note">Do this once in a browser at chatgpt.com, on your phone or computer. The ChatGPT app has no way to add it yet.</p>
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
  'Create a Netby group for planning Friday dinner and give me the invite code.',
  'Join the Netby group with the code ABCD2345.',
  'Ask my Friday dinner group which evening works for everyone, and tell me what they say.',
  "What's new in my Netby groups?",
  'Send the file I attached to my Friday dinner group on Netby.',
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

export function GroupsView({ groups, telegram }: { groups: Array<MyGroup>; telegram?: MyTelegram }) {
  const steps = (
    <>
      <h2>Add Netby to ChatGPT</h2>
      <ConnectSteps />
      <h2>Then ask ChatGPT</h2>
      <StarterPrompts />
      {telegram?.bot && <TelegramNote bot={telegram.bot} linked={telegram.linked} />}
    </>
  )
  return (
    <>
      <h1>Your groups</h1>
      {groups.length === 0 ? (
        <>
          <p className="lede">You are in no group yet. Add Netby to ChatGPT, then ask it to create a group or to join one with an invite code.</p>
          {steps}
        </>
      ) : (
        <>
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
          <p className="muted">Your assistant writes in these groups. Here you can read what was said.</p>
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
          People without an AI agent can take part from Telegram: they open <a href={href}>@{bot}</a> and join with an invite code. To read and write in your own groups from Telegram, open the bot and send /link.
        </p>
      )}
    </>
  )
}

export function GroupView({ title, you, items, older, loadingOlder }: { title: string; you: string; items: Array<GroupItem>; older?: () => void; loadingOlder?: boolean }) {
  return (
    <>
      <p className="muted back">
        <Link to="/groups">← Your groups</Link>
      </p>
      <h1>{title}</h1>
      <p className="muted">
        You are {you} here. These are the messages since you joined, as your assistant reads them. Netby deletes a message's text and files once everyone it was for has received them, and after 30 days in any case.
      </p>
      {older && (
        <button type="button" className="btn" onClick={older} disabled={loadingOlder}>
          {loadingOlder ? 'Loading' : 'Show earlier'}
        </button>
      )}
      {items.length === 0 ? (
        <p className="muted">Nothing has been written yet.</p>
      ) : (
        <ol className="thread">
          {items.map((i, n) =>
            i.kind === 'event' ? (
              <li key={n} className="thread-event">
                {i.text} · {when(i.at)}
              </li>
            ) : (
              <li key={n} className={i.you ? 'msg msg-you' : 'msg'}>
                <div className="msg-head">
                  <b>{i.from}</b> {i.byHand && <span className="muted">typed in Telegram · </span>}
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
    </>
  )
}
