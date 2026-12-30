import { createFileRoute } from '@tanstack/react-router'
import { Site } from '#/components/Site'

/* /design: every token and part of src/ui.css on one page, to check a
   change against before it reaches a real page (docs/design.md). Not
   linked from anywhere and not indexed. */
export const Route = createFileRoute('/design')({
  head: () => ({ meta: [{ title: 'Design | Netby' }, { name: 'robots', content: 'noindex, nofollow' }] }),
  component: DesignPage,
})

const COLOURS = ['--ink', '--ink-2', '--ink-3', '--blue', '--blue-text', '--blue-wash', '--ground', '--ground-2', '--surface', '--line-strong', '--flag', '--ok']
const TYPE: Array<[string, string]> = [
  ['--text-h2', 'A page title'],
  ['--text-title', "A card's title"],
  ['--text-h3', 'A heading in a page'],
  ['--text-l', 'The lede under a title'],
  ['--text-m', 'Body text and controls'],
  ['--text-s', 'A note under a control'],
  ['--text-xs', 'A label or a date'],
]
const SPACE = ['--s-1', '--s-2', '--s-3', '--s-4', '--s-5', '--s-6', '--s-7', '--s-8']
const RADII = ['--r-xs', '--r-s', '--r-m', '--r-l']

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="ds-section">
      <h2>{title}</h2>
      {children}
    </section>
  )
}

function DesignPage() {
  return (
    <Site>
      <div className="page page-wide ds">
        <h1>Design</h1>
        <p className="lede">The tokens and parts every Netby page is built from (src/ui.css). A page uses these and adds none of its own.</p>

        <Section title="Colour">
          <div className="ds-grid">
            {COLOURS.map((c) => (
              <div key={c} className="ds-swatch">
                <span style={{ background: `var(${c})` }} />
                <code>{c}</code>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Type">
          <div className="stack">
            {TYPE.map(([t, label]) => (
              <div key={t} className="ds-row">
                <code>{t}</code>
                <span style={{ fontSize: `var(${t})`, fontWeight: t.includes('h') || t === '--text-title' ? 650 : 400, lineHeight: 1.2 }}>{label}</span>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Space and radius">
          <div className="stack-s">
            {SPACE.map((s) => (
              <div key={s} className="ds-row">
                <code>{s}</code>
                <span className="ds-bar" style={{ width: `var(${s})` }} />
              </div>
            ))}
          </div>
          <div className="ds-grid" style={{ marginTop: 'var(--s-5)' }}>
            {RADII.map((r) => (
              <div key={r} className="ds-swatch">
                <span style={{ borderRadius: `var(${r})`, background: 'var(--surface)', border: '1px solid var(--line-strong)' }} />
                <code>{r}</code>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Buttons">
          <div className="ds-buttons">
            <button type="button" className="btn btn-primary btn-l">
              Primary, one per screen
            </button>
            <button type="button" className="btn btn-l">
              Plain
            </button>
            <button type="button" className="btn">
              Plain, 44px
            </button>
            <button type="button" className="btn btn-s">
              Small, header
            </button>
            <button type="button" className="btn btn-text">
              Text
            </button>
            <button type="button" className="btn btn-primary" aria-busy="true">
              Working…
            </button>
          </div>
        </Section>

        <Section title="Fields and notices">
          <div className="ds-two">
            <div className="stack">
              <label className="field">
                <span>Email address</span>
                <input type="email" placeholder="you@example.com" />
              </label>
              <label className="field">
                <span>Code</span>
                <input inputMode="numeric" defaultValue="12345" aria-invalid="true" />
                <span className="field-note">The code has 6 digits.</span>
              </label>
              <label className="field">
                <span>Write to the group</span>
                <textarea placeholder="Everyone in the group gets it." />
              </label>
            </div>
            <div className="stack">
              <p className="notice">A plain notice.</p>
              <p className="notice notice-error">That code did not work. Check it, or ask for a new one.</p>
              <p className="notice notice-ok">You are in the group.</p>
              <p className="or">or</p>
              <div className="copy">
                <p className="copy-text">https://netby.ai/join/K7M42QXA?by=3f9a1c0d2b7e</p>
                <button type="button" className="btn">
                  Copy
                </button>
              </div>
              <details className="fold">
                <summary>Plugin page didn't open? Add Netby by hand</summary>
                <div className="fold-body">
                  <p className="muted">A second way, for the few who need it, behind a row that says what is inside.</p>
                </div>
              </details>
              <div className="faces">
                <span className="face face-1">S</span>
                <span className="face face-2">D</span>
                <span className="face face-3">A</span>
                <span>3 people are in this group</span>
              </div>
            </div>
          </div>
        </Section>

        <Section title="Invite">
          <div className="invite">
            <p className="invite-text">{'I started a Netby group for "Fix the signup bug" so our AI assistants can work on it together and bring back answers, instead of us forwarding messages. Join here: https://netby.ai/join/K7M42QXA?by=3f9a1c0d2b7e\nIt opens in Telegram, in your browser, or with your own AI assistant, with nothing to set up.'}</p>
            <div className="share-row">
              <button type="button" className="btn btn-primary btn-l">
                Copy message
              </button>
              <button type="button" className="btn btn-l">
                Telegram
              </button>
              <button type="button" className="btn btn-l">
                WhatsApp
              </button>
            </div>
          </div>
        </Section>

        <Section title="Cards and choices">
          <div className="ds-two">
            <div className="card stack">
              <p className="label">Invitation</p>
              <h3 className="card-title">Sam invited you to Release on Thursday</h3>
              <p className="card-lede">A card holds one task: sign in, join, download.</p>
              <button type="button" className="btn btn-primary btn-l btn-block">
                The card's main action
              </button>
            </div>
            <ul className="choices">
              <li className="choice">
                <div>
                  <p className="choice-title">The way most people want</p>
                  <p className="choice-text">Comes first and carries the primary button.</p>
                </div>
                <button type="button" className="btn btn-primary btn-l btn-block">
                  Open in Telegram
                </button>
              </li>
              <li className="choice">
                <div>
                  <p className="choice-title">Another way</p>
                  <p className="choice-text">Always visible, never behind a small link.</p>
                </div>
                <button type="button" className="btn btn-l btn-block">
                  Sign in to join
                </button>
              </li>
            </ul>
          </div>
          <div className="ds-grid" style={{ marginTop: 'var(--s-5)' }}>
            <div className="stat">
              <div className="stat-name">Active groups</div>
              <div className="stat-value">12</div>
              <div className="stat-detail">A number on /admin</div>
            </div>
          </div>
        </Section>
      </div>
    </Site>
  )
}
