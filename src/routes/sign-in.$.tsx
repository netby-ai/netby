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
    const res = await run(() => authClient.emailOtp.sendVerificationOtp({ email, type: 'sign-in' }), methods.google ? 'We could not send the code just now. Try again in a minute, or continue with Google.' : 'We could not send the code just now. Try again in a minute.')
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

  /* The error stands right above the button that caused it. */
  const errorNote = error && (
    <p className="notice notice-error" role="alert">
      {error}
    </p>
  )

  return (
    <Site nav="none">
      <div className="center">
        <div className="card stack">
          <div className="stack-s">
            <h1 className="card-title">Sign in to Netby</h1>
            {mode === 'start' && <p className="card-lede">New here? Signing in makes your account.</p>}
          </div>
          {mode === 'start' && (
            <>
              {methods.google && (
                <>
                  <button type="button" className="btn btn-l btn-block" disabled={busy} onClick={google}>
                    <GoogleMark />
                    Continue with Google
                  </button>
                  <p className="or">or</p>
                </>
              )}
              <form onSubmit={continueWithEmail} className="stack">
                <label className="field">
                  <span>Email address</span>
                  <input type="email" required autoComplete="username email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
                </label>
                {errorNote}
                <button type="submit" className="btn btn-primary btn-l btn-block" disabled={busy}>
                  Continue
                </button>
              </form>
            </>
          )}
          {mode === 'password' && (
            <form onSubmit={withPassword} className="stack">
              <p className="muted">
                {email} ·{' '}
                <button type="button" className="link-button" onClick={() => { setPassword(''); setMode('start') }}>
                  Change
                </button>
              </p>
              <label className="field">
                <span>Password</span>
                <input type="password" required autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              {errorNote}
              <button type="submit" className="btn btn-primary btn-l btn-block" disabled={busy}>
                Sign in
              </button>
              {methods.emailCode && (
                <button type="button" className="btn btn-text" disabled={busy} onClick={() => sendCode()}>
                  Email me a code instead
                </button>
              )}
            </form>
          )}
          {mode === 'code' && (
            <form onSubmit={checkCode} className="stack">
              <p className="card-lede">We sent a 6-digit code to {email}. It works for 10 minutes.</p>
              <label className="field">
                <span>Code</span>
                <input inputMode="numeric" autoComplete="one-time-code" required autoFocus pattern="[0-9 ]{6,7}" value={code} onChange={(e) => setCode(e.target.value)} />
              </label>
              {errorNote}
              <button type="submit" className="btn btn-primary btn-l btn-block" disabled={busy}>
                Sign in
              </button>
              <button type="button" className="btn btn-text" onClick={() => setMode('start')}>
                Use another address
              </button>
            </form>
          )}
        </div>
      </div>
    </Site>
  )
}

/* Google's «G», as its sign-in guidelines ask a Google button to show. */
function GoogleMark() {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.97 10.72A5.41 5.41 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 9 0 9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z" />
    </svg>
  )
}
