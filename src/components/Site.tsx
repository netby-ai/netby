import { Show, SignOutButton, useUser } from '@clerk/tanstack-react-start'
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
  return (
    <nav className="site-nav">
      <a href="/#how" className="desk">
        How it works
      </a>
      <Link to="/privacy" className="desk">
        Privacy
      </Link>
      <Show when="signed-out">
        <a className="btn" href={signIn}>
          Sign in
        </a>
      </Show>
      <Show when="signed-in">
        <Link className="btn" to="/groups">
          Your groups
        </Link>
      </Show>
    </nav>
  )
}

/* The signed-in header: their groups, their address, «Sign out». */
function AccountNav() {
  const { user } = useUser()
  const email = user?.primaryEmailAddress?.emailAddress
  return (
    <nav className="site-nav">
      <Link to="/groups">Your groups</Link>
      {email && <span className="who desk">{email}</span>}
      <SignOutButton redirectUrl="/">
        <button type="button" className="btn">
          Sign out
        </button>
      </SignOutButton>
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
