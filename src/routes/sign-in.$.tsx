import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { Site } from '#/components/Site'
import { authClient } from '#/lib/auth/client'
import { signInMethods } from '#/lib/auth/methods'
import { signInStep } from '#/lib/auth/sign-in-step'

/* Signing in to Netby (docs/netby.md, «Sign-in»): Google, or the email
   address first and then, as on Clerk's page, a password for an account
   that has one or a code sent by email for any other. The same page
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
  const [mode, setMode] = useState<'start' | 'password' | 'code'>('start')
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

  async function sendCode() {
    const res = await run(() => authClient.emailOtp.sendVerificationOtp({ email, type: 'sign-in' }), 'The code could not be sent. Check the address and try again.')
    if (!res.error) setMode('code')
  }

  /* The first step, as Clerk's page had it: the address, then a password
     box if the account has a password, otherwise a code by email. */
  async function continueWithEmail(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    let step: Awaited<ReturnType<typeof signInStep>>
    try {
      step = await signInStep({ data: { email } })
    } catch {
      setBusy(false)
      setError('Something went wrong. Try again.')
      return
    }
    setBusy(false)
    if ('tooMany' in step) return setError('Too many tries. Wait a minute and try again.')
    if (step.password) return setMode('password')
    if (methods.emailCode) return sendCode()
    setError(methods.google ? 'This address has no password. Continue with Google.' : 'This address has no password.')
  }

  async function withPassword(e: React.FormEvent) {
    e.preventDefault()
    const res = await run(() => authClient.signIn.email({ email, password }), 'The password is not right.')
    if (!res.error) go(res.data)
  }

  async function checkCode(e: React.FormEvent) {
    e.preventDefault()
    const res = await run(() => authClient.signIn.emailOtp({ email, otp: code.trim() }), 'That code did not work. Check it, or ask for a new one.')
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
              <form onSubmit={continueWithEmail} className="auth-form">
                <label>
                  Email address
                  <input type="email" required autoComplete="username email" value={email} onChange={(e) => setEmail(e.target.value)} />
                </label>
                <button type="submit" className="btn btn-primary auth-wide" disabled={busy || !email}>
                  Continue
                </button>
              </form>
            </>
          )}
          {mode === 'password' && (
            <form onSubmit={withPassword} className="auth-form">
              <p>{email}</p>
              <label>
                Password
                <input type="password" required autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              <button type="submit" className="btn btn-primary auth-wide" disabled={busy || !password}>
                Sign in
              </button>
              <p className="muted">
                {methods.emailCode && (
                  <>
                    <button type="button" className="link-button" disabled={busy} onClick={() => sendCode()}>
                      Email me a code instead
                    </button>
                    {' · '}
                  </>
                )}
                <button type="button" className="link-button" onClick={() => { setPassword(''); setMode('start') }}>
                  Use another address
                </button>
              </p>
            </form>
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
          {error && <p className="auth-error">{error}</p>}
          <p className="muted">New to Netby? Signing in with Google or an emailed code makes your account.</p>
        </div>
      </div>
    </Site>
  )
}
