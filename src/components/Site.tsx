import { authClient } from '#/lib/auth/client'
import { Link } from '@tanstack/react-router'

/* The frame of every page of netby.ai: the header, the page, the footer
   (docs/design.md). The file pages under /files are plain HTML and draw
   the same header and footer themselves (file-confirmation.ts). */

const SOURCE = 'https://github.com/netby-ai/netby'

const signIn = '/sign-in?redirect_url=%2Fgroups'

/* The public header: the logo, two links, «Sign in». Someone signed in
   sees «Your groups» instead. */
function PublicNav() {
  const session = authClient.useSession()
  return (
    <nav className="site-nav">
      <a href="/how" className="desk">
        How it works
      </a>
      <Link to="/privacy" className="desk">
        Privacy
      </Link>
      {session.data ? (
        <Link className="btn btn-s" to="/groups">
          Your groups
        </Link>
      ) : (
        <a className="btn btn-s" href={signIn}>
          Sign in
        </a>
      )}
    </nav>
  )
}

/* The signed-in header: their groups, their address, «Sign out». */
function AccountNav() {
  const session = authClient.useSession()
  const email = session.data?.user.email
  return (
    <nav className="site-nav">
      <Link to="/groups">Your groups</Link>
      {email && <span className="who desk">{email}</span>}
      <button
        type="button"
        className="btn btn-s"
        onClick={async () => {
          await authClient.signOut()
          window.location.href = '/'
        }}
      >
        Sign out
      </button>
    </nav>
  )
}

/* The footer of every page: what the front page leaves out, one link each
   (2026-12-29), then the legal pages. Telegram shows where the page knows
   the bot (the front page and /how). */
export function SiteFooter({ telegram }: { telegram?: string | null }) {
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <Link to="/" aria-label="Netby" className="site-footer-logo">
          <img src="/logo.svg" alt="Netby" />
        </Link>
        <nav aria-label="About Netby">
          <Link to="/how">How it works</Link>
          <Link to="/demo">Demo</Link>
          {telegram && <a href={`https://t.me/${telegram}`}>Telegram</a>}
          <Link to="/docs/claude">Docs</Link>
          <Link to="/privacy">Privacy</Link>
          <Link to="/terms">Terms</Link>
          <Link to="/support">Support</Link>
          <a href={SOURCE}>GitHub</a>
        </nav>
      </div>
    </footer>
  )
}

/* fit: the page is one screen with no scroll (the front page): the main
   part takes the height left and the footer sits close under it. */
export function Site({ nav = 'public', fit = false, telegram, children }: { nav?: 'public' | 'account' | 'none'; fit?: boolean; telegram?: string | null; children: React.ReactNode }) {
  return (
    <div className={fit ? 'site site-fit' : 'site'}>
      <header className="site-header">
        <div className="site-header-inner">
          <Link to="/" className="brand" aria-label="Netby home">
            <img src="/logo.svg" alt="Netby" />
          </Link>
          {nav === 'public' && <PublicNav />}
          {nav === 'account' && <AccountNav />}
        </div>
      </header>
      <main className="site-main">{children}</main>
      <SiteFooter telegram={telegram} />
    </div>
  )
}
