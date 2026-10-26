import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Account, LedgerAuth } from '../lib/auth'
import { errorMessage } from '../lib/errors'
import { setLedgerDatabaseName, userDatabaseName } from '../lib/storageScope'
import './auth.css'

type Access =
  | { status: 'checking' }
  | { status: 'signed-out' }
  | { status: 'allowed'; account: Account }
  | { status: 'denied'; account: Account }
  | { status: 'reload-required' }
  | { status: 'error'; message: string }

interface AuthGateProps {
  auth: LedgerAuth
  children: ReactNode
}

export function AuthGate({ auth, children }: AuthGateProps) {
  const [access, setAccess] = useState<Access>({ status: 'checking' })
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const pageUserId = useRef<string | null>(null)

  useEffect(() => {
    let disposed = false
    let version = 0
    let activeUserId: string | null = null
    let signingOut = false

    async function check() {
      if (disposed || signingOut) return
      const request = ++version
      const current = () => !disposed && request === version
      try {
        const account = await auth.account()
        if (!current()) return
        if (!account || account.id !== activeUserId) {
          setLedgerDatabaseName(null)
          activeUserId = null
          setAccess(account ? { status: 'checking' } : { status: 'signed-out' })
        }
        if (!account) return
        // A new page discards pending file reads/saves belonging to the previous account.
        if (pageUserId.current && pageUserId.current !== account.id) {
          setAccess({ status: 'reload-required' })
          return
        }
        const allowed = await auth.isAllowed()
        if (!current()) return
        if (!allowed) {
          setLedgerDatabaseName(null)
          activeUserId = null
          setAccess({ status: 'denied', account })
          return
        }
        setLedgerDatabaseName(userDatabaseName(account.id))
        pageUserId.current = account.id
        activeUserId = account.id
        setAccess({ status: 'allowed', account })
      } catch (reason) {
        if (!current()) return
        setLedgerDatabaseName(null)
        activeUserId = null
        setAccess({ status: 'error', message: errorMessage(reason) })
      }
    }

    function sessionChanged() {
      if (!signingOut) void check()
    }

    function authChanged(userId: string | null) {
      if (disposed || signingOut) return
      version += 1
      if (userId !== activeUserId) {
        activeUserId = null
        setLedgerDatabaseName(null)
        setAccess({ status: 'checking' })
      }
      // Supabase auth callbacks hold a lock; defer any further SDK requests.
      window.setTimeout(() => void check(), 0)
    }

    function lock() {
      signingOut = true
      version += 1
      activeUserId = null
      setLedgerDatabaseName(null)
      setAccess({ status: 'signed-out' })
    }

    const unsubscribe = auth.subscribe(authChanged)
    window.addEventListener('focus', sessionChanged)
    window.addEventListener('online', sessionChanged)
    window.addEventListener('ledger-lock', lock)
    void check()
    return () => {
      disposed = true
      version += 1
      setLedgerDatabaseName(null)
      unsubscribe()
      window.removeEventListener('focus', sessionChanged)
      window.removeEventListener('online', sessionChanged)
      window.removeEventListener('ledger-lock', lock)
    }
  }, [auth, retry])

  async function signIn() {
    setBusy(true)
    setActionError('')
    try {
      await auth.signIn()
    } catch (reason) {
      setActionError(`Could not start Google sign-in. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    if (!window.confirm('Sign out? Unsaved form changes will be discarded. Saved records stay on this browser and are not synced to the cloud yet.')) return
    window.dispatchEvent(new Event('ledger-lock'))
    setBusy(true)
    setActionError('')
    try {
      await auth.signOut()
      setRetry((value) => value + 1)
    } catch (reason) {
      setActionError(`Your ledger is locked, but sign-out failed. ${errorMessage(reason)} Retry signing out.`)
    } finally {
      setBusy(false)
    }
  }

  if (access.status === 'allowed') {
    return (
      <>
        <div className="account-bar">
          <span>{access.account.email}<small>Account-specific local records. Cloud sync is not built yet.</small></span>
          <button className="secondary" disabled={busy} onClick={() => void signOut()}>Sign out</button>
        </div>
        <div key={access.account.id}>{children}</div>
      </>
    )
  }

  return (
    <main className="auth-screen">
      <section className="auth-card" aria-labelledby="login-title">
        <img src="/ledger.svg" width="56" height="56" alt="" />
        <h1 id="login-title">Personal Ledger</h1>
        {access.status === 'checking' ? <p role="status">Checking your account and invitation...</p>
          : access.status === 'reload-required' ? <>
            <p>Account changed. Reload to safely open the other account.</p>
            <button className="primary" onClick={() => window.location.reload()}>Reload to switch account</button>
          </>
          : access.status === 'denied' ? <>
            <h2>Invitation required</h2>
            <p>{access.account.email} is not approved. Ask the administrator for access or sign out to use a different Google account.</p>
          </> : access.status === 'error' ? <>
            <p className="error" role="alert">Could not verify access. {access.message}</p>
            <button className="secondary" disabled={busy} onClick={() => setRetry((value) => value + 1)}>Retry access check</button>
          </> : <>
            <p>Sign in with an invited Google account to open your ledger.</p>
            <button className="primary" disabled={busy} onClick={() => void signIn()}>{busy ? 'Working...' : 'Sign in with Google'}</button>
          </>}
        {access.status !== 'checking' && <button className="text-button" disabled={busy} onClick={() => void signOut()}>Sign out / change account</button>}
        {actionError && <p className="error" role="alert">{actionError}</p>}
        <p className="auth-note">An internet connection is required to verify access when opening the app. Financial records remain in this browser, separate for each account; they do not sync between devices yet. Existing pre-login dummy data is left untouched.</p>
      </section>
    </main>
  )
}
