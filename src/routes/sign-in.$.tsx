import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { Site } from '#/components/Site'
import { authClient } from '#/lib/auth/client'
import { signInMethods } from '#/lib/auth/methods'

/* Signing in to Netby (docs/netby.md, «Sign-in»): Google, a code sent by
   email, or a password for the accounts that have one. The same page
   serves an agent's connection: Netby's authorization server sends the
   person here with its signed request in the address, and once they are
   signed in it carries on to the agent: authClient adds the request to
   each call, and the server answers with where to go, or, for Google,
   goes there itself after Google sends the person back. Otherwise the
   person goes to redirect_url, a path on this site, or to their groups. */

export const Route = createFileRoute('/sign-in/$')({
  head: () => ({ meta: [{ title: 'Sign in | Netby' }] }),
  loader: () => signInMethods(),
  component: SignInPage,
})

/* Only a path on this site: never another host. */
function afterSignIn(): string {
  const back = new URLSearchParams(window.location.search).get('redirect_url')
  return back && back.startsWith('/') && !back.startsWith('//') ? back : '/groups'
}

/* Where to go once signed in: the agent's next step when the server names
   one, otherwise afterSignIn(). */
function go(data: unknown) {
  const url = (data as { url?: unknown } | null)?.url
  window.location.href = typeof url === 'string' && url ? url : afterSignIn()
}

function SignInPage() {
  const methods = Route.useLoaderData()
  const [mode, setMode] = useState<'start' | 'code' | 'password'>('start')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run(fn: () => Promise<{ data?: unknown; error?: { message?: string } | null }>, failed: string) {
    setBusy(true)
    setError(null)
    try {
      const res = await fn()
      if (res.error) setError(failed)
      return res
    } catch {
      setError(failed)
      return { error: { message: failed } }
    } finally {
      setBusy(false)
    }
  }

  async function google() {
    const res = await run(() => authClient.signIn.social({ provider: 'google', callbackURL: afterSignIn() }), 'Signing in with Google did not start. Try again.')
    if (!res.error) go(res.data)
  }

  async function sendCode(e: React.FormEvent) {
    e.preventDefault()
    const res = await run(() => authClient.emailOtp.sendVerificationOtp({ email, type: 'sign-in' }), 'The code could not be sent. Check the address and try again.')
    if (!res.error) setMode('code')
  }

  async function checkCode(e: React.FormEvent) {
    e.preventDefault()
    const res = await run(() => authClient.signIn.emailOtp({ email, otp: code.trim() }), 'That code did not work. Check it, or ask for a new one.')
    if (!res.error) go(res.data)
  }

  async function withPassword(e: React.FormEvent) {
    e.preventDefault()
    const res = await run(() => authClient.signIn.email({ email, password }), 'The address or the password is not right.')
    if (!res.error) go(res.data)
  }

  return (
    <Site nav="none">
      <div className="auth">
        <div className="auth-card">
          <h1>Sign in to Netby</h1>
          {mode === 'start' && (
            <>
              {methods.google && (
                <button type="button" className="btn btn-large auth-wide" disabled={busy} onClick={google}>
                  Continue with Google
                </button>
              )}
              {methods.emailCode && (
                <form onSubmit={sendCode} className="auth-form">
                  <label>
                    Email address
                    <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                  </label>
                  <button type="submit" className="btn btn-primary auth-wide" disabled={busy || !email}>
                    Email me a code
                  </button>
                </form>
              )}
              <p className="muted">
                <button type="button" className="link-button" onClick={() => setMode('password')}>
                  Sign in with a password
                </button>
              </p>
            </>
          )}
          {mode === 'code' && (
            <form onSubmit={checkCode} className="auth-form">
              <p>We sent a 6-digit code to {email}. It works for 10 minutes.</p>
              <label>
                Code
                <input inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9 ]{6,7}" value={code} onChange={(e) => setCode(e.target.value)} />
              </label>
              <button type="submit" className="btn btn-primary auth-wide" disabled={busy || !code}>
                Sign in
              </button>
              <p className="muted">
                <button type="button" className="link-button" onClick={() => setMode('start')}>
                  Use another address
                </button>
              </p>
            </form>
          )}
          {mode === 'password' && (
            <form onSubmit={withPassword} className="auth-form">
              <label>
                Email address
                <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </label>
              <label>
                Password
                <input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              <button type="submit" className="btn btn-primary auth-wide" disabled={busy || !email || !password}>
                Sign in
              </button>
              <p className="muted">
                <button type="button" className="link-button" onClick={() => setMode('start')}>
                  Other ways to sign in
                </button>
              </p>
            </form>
          )}
          {error && <p className="auth-error">{error}</p>}
          <p className="muted">New to Netby? Signing in with Google or an emailed code makes your account.</p>
        </div>
      </div>
    </Site>
  )
}
