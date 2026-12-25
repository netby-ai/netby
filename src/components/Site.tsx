import { authClient } from '#/lib/auth/client'
import { Link } from '@tanstack/react-router'
import { SITE } from '#/lib/site'

/* The frame of every page of netby.ai: the header, the page, the footer
   (docs/design.md). The file pages under /files are plain HTML and draw
   the same header and footer themselves (file-confirmation.ts). */

export const LEGAL_LINKS = [
  { to: '/privacy', label: 'Privacy policy' },
  { to: '/terms', label: 'Terms of use' },
  { to: '/support', label: 'Support' },
] as const

const signIn = '/sign-in?redirect_url=%2Fgroups'

/* The public header: the logo, two links, «Sign in». Someone signed in
   sees «Your groups» instead. */
function PublicNav() {
  const session = authClient.useSession()
  return (
    <nav className="site-nav">
      <a href="/#how" className="desk">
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

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <Link to="/" aria-label="Netby">
          <img src="/logo.svg" alt="Netby" />
        </Link>
        <nav aria-label="About Netby">
          {LEGAL_LINKS.map((l) => (
            <Link key={l.to} to={l.to}>
              {l.label}
            </Link>
          ))}
          <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a>
        </nav>
      </div>
    </footer>
  )
}

export function Site({ nav = 'public', children }: { nav?: 'public' | 'account' | 'none'; children: React.ReactNode }) {
  return (
    <div className="site">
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
      <SiteFooter />
    </div>
  )
}
