import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Account, LedgerAuth } from '../lib/auth'
import { errorMessage } from '../lib/errors'
import { createSyncControlRepository, eraseLocalLedgerData } from '../lib/db'
import { setLedgerDatabaseName, userDatabaseName } from '../lib/storageScope'
import './auth.css'
import { CloudSync } from './CloudSync'
import type { CloudSyncOverview } from './CloudSync'

type Access =
  | { status: 'checking' }
  | { status: 'signed-out' }
  | { status: 'allowed'; account: Account }
  | { status: 'denied'; account: Account }
  | { status: 'reload-required' }
  | { status: 'error'; message: string }

interface AuthGateProps {
  auth: LedgerAuth
  allowLocalMode?: boolean
  children: ReactNode | ((account: Account, controls: AuthGateControls) => ReactNode)
}

export interface AuthGateControls {
  syncOverview: CloudSyncOverview
  openSync: () => void
  setAutoSync: (enabled: boolean) => Promise<void>
}

export function AuthGate({ auth, allowLocalMode = false, children }: AuthGateProps) {
  const [access, setAccess] = useState<Access>({ status: 'checking' })
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const pageUserId = useRef<string | null>(null)
  const [syncBusy, setSyncBusy] = useState(false)
  const [ledgerSuspended, setLedgerSuspended] = useState(false)
  const [syncStatusVisible, setSyncStatusVisible] = useState(false)
  const [ledgerVersion, setLedgerVersion] = useState(0)
  const syncApplied = useCallback(() => setLedgerVersion((value) => value + 1), [])
  const [syncOverview, setSyncOverview] = useState<CloudSyncOverview>({
    pendingOperations: 0, enabled: false, paused: true, autoSync: false, setupPending: false, busy: false,
  })
  const [accessOpen, setAccessOpen] = useState(false)
  const [syncOpen, setSyncOpen] = useState(false)
  const [deleteConfirmation, setDeleteConfirmation] = useState('')
  const [deleteRequested, setDeleteRequested] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [deleteMessage, setDeleteMessage] = useState('')
  const [eraseConfirmation, setEraseConfirmation] = useState('')
  const [eraseRequested, setEraseRequested] = useState(false)
  const [eraseBusy, setEraseBusy] = useState(false)
  const [eraseError, setEraseError] = useState('')
  const [eraseMessage, setEraseMessage] = useState('')
  const [logoutErased, setLogoutErased] = useState(false)
  const [logoutProcessing, setLogoutProcessing] = useState(false)
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const accountMenu = useRef<HTMLDivElement>(null)
  const [adminAllowed, setAdminAllowed] = useState(false)
  const [adminPendingCount, setAdminPendingCount] = useState(0)
  const updateSyncOverview = useCallback((overview: CloudSyncOverview) => {
    setSyncOverview((previous) => previous.pendingOperations === overview.pendingOperations
      && previous.enabled === overview.enabled && previous.paused === overview.paused
      && previous.autoSync === overview.autoSync && previous.autoSyncError === overview.autoSyncError
      && previous.setupPending === overview.setupPending && previous.busy === overview.busy ? previous : overview)
  }, [])
  const openSync = useCallback(() => setSyncOpen(true), [])
  const syncControl = useMemo(() => createSyncControlRepository(), [])
  const updateSyncBusy = useCallback((nextBusy: boolean, suspendLedger = nextBusy, showStatus = nextBusy) => {
    setSyncBusy(nextBusy)
    setLedgerSuspended(suspendLedger)
    setSyncStatusVisible(showStatus)
  }, [])
  const setAutoSync = useCallback(async (enabled: boolean) => {
    const next = await syncControl.setAutomatic(enabled)
    setSyncOverview((previous) => ({
      ...previous, enabled: next.enabled, paused: next.paused, autoSync: next.autoSync ?? false,
      setupPending: Boolean(next.setup),
    }))
  }, [syncControl])
  async function toggleAutoSync() {
    if (!syncOverview.enabled || syncOverview.setupPending) {
      openSync()
      return
    }
    try {
      await setAutoSync(!syncOverview.autoSync)
    } catch (reason) {
      setActionError(`Could not change Auto sync. ${errorMessage(reason)}`)
    }
  }
  const accessDialog = useRef<HTMLDialogElement>(null)
  const syncDialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = accessDialog.current
    if (accessOpen && dialog && !dialog.open) dialog.showModal()
    else if (!accessOpen && dialog?.open) dialog.close()
  }, [accessOpen])

  useEffect(() => {
    const dialog = syncDialog.current
    if (syncOpen && dialog && !dialog.open) dialog.showModal()
    else if (!syncOpen && dialog?.open) dialog.close()
  }, [syncOpen])

  useEffect(() => {
    if (!accountMenuOpen) return
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !accountMenu.current?.contains(event.target)) setAccountMenuOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAccountMenuOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [accountMenuOpen])

  useEffect(() => {
    if (access.status !== 'allowed') {
      return
    }
    let active = true
    async function refreshAdmin() {
      try {
        const allowed = await auth.isAdmin()
        if (!active) return
        setAdminAllowed(allowed)
        if (!allowed) {
          setAdminPendingCount(0)
          return
        }
        const invites = await auth.listInvites()
        if (active) setAdminPendingCount(invites.filter((invite) => invite.status === 'pending').length)
      } catch {
        if (active) {
          setAdminAllowed(false)
          setAdminPendingCount(0)
        }
      }
    }
    void refreshAdmin()
    window.addEventListener('ledger-invites-changed', refreshAdmin)
    return () => {
      active = false
      window.removeEventListener('ledger-invites-changed', refreshAdmin)
    }
  }, [access, auth])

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

  function useLocalMode() {
    window.localStorage.removeItem('personal-ledger.auth-mode')
    window.location.reload()
  }

  async function signOut() {
    if (access.status !== 'allowed') {
      if (logoutErased) {
        setBusy(true)
        setActionError('')
        try {
          await auth.signOut()
          setLogoutErased(false)
          setRetry((value) => value + 1)
        } catch (reason) {
          setActionError(`Local data was already erased, but sign-out failed. ${errorMessage(reason)} Retry sign out.`)
        } finally {
          setBusy(false)
        }
        return
      }
      if (!window.confirm('Sign out? No local data will be erased because no approved account is open.')) return
      window.dispatchEvent(new Event('ledger-lock'))
      setBusy(true)
      setActionError('')
      try {
        await auth.signOut()
        setRetry((value) => value + 1)
      } catch (reason) {
        setActionError(`Sign out failed. ${errorMessage(reason)} Retry signing out.`)
      } finally {
        setBusy(false)
      }
      return
    }
    if (syncBusy || syncOverview.setupPending) {
      setActionError('Finish synchronization or safely resolve the pending first-sync setup before signing out and erasing local data.')
      return
    }
    if (!window.confirm('Sign out and permanently erase this account’s local records, attachments, pending saves and sync setup from this browser, including records that have never been uploaded? Any open form changes will also be discarded. Cloud data, your account and downloaded exports will not be changed. Cancel to keep this browser data and stay signed in.')) return
    setBusy(true)
    setSyncBusy(true)
    setLedgerSuspended(true)
    setSyncStatusVisible(true)
    setLogoutProcessing(true)
    setActionError('')
    let erased = false
    try {
      window.dispatchEvent(new Event('ledger-logout-starting'))
      await eraseLocalLedgerData(access.account.id)
      erased = true
      setLogoutErased(true)
      window.dispatchEvent(new Event('ledger-lock'))
      await auth.signOut()
      setLogoutErased(false)
      setRetry((value) => value + 1)
    } catch (reason) {
      setActionError(erased
        ? `Local data was erased, but sign-out failed. ${errorMessage(reason)} Sign out again to finish.`
        : `Local data was not erased, so you are still signed in. ${errorMessage(reason)}`)
      if (!erased) window.dispatchEvent(new Event('ledger-logout-cancelled'))
    } finally {
      setBusy(false)
      setSyncBusy(false)
      setSyncStatusVisible(false)
      if (!erased) setLedgerSuspended(false)
      setLogoutProcessing(false)
    }
  }

  function refreshLedger() {
    if (!window.confirm('Refresh the ledger from this browser? Any open form or sync review will be discarded.')) return
    setAccessOpen(false)
    setSyncOpen(false)
    setLedgerVersion((value) => value + 1)
  }

  async function deleteServerData(account: Account) {
    if (deleteConfirmation !== 'DELETE' || deleteBusy || eraseBusy || syncBusy) return
    setDeleteBusy(true)
    setDeleteError('')
    setDeleteMessage('')
    try {
      await auth.deleteMyServerData(account.id)
      setDeleteMessage('Server ledger data and attachment files were deleted. Browser-local records and sign-in were not changed.')
      setDeleteConfirmation('')
      setDeleteRequested(false)
    } catch (reason) {
      setDeleteError(errorMessage(reason))
    } finally {
      setDeleteBusy(false)
    }
  }

  async function eraseLocalData(account: Account) {
    if (eraseConfirmation !== 'ERASE' || eraseBusy || deleteBusy || syncBusy || syncOverview.setupPending) return
    setEraseBusy(true)
    setEraseError('')
    setEraseMessage('')
    try {
      await eraseLocalLedgerData(account.id)
      setLedgerVersion((value) => value + 1)
      setSyncOpen(false)
      setEraseMessage('This browser’s ledger records, attachments, pending saves and sync setup were erased. Cloud data, sign-in and downloaded exports were not changed.')
      setEraseConfirmation('')
      setEraseRequested(false)
    } catch (reason) {
      setEraseError(errorMessage(reason))
    } finally {
      setEraseBusy(false)
    }
  }

  if (access.status === 'allowed') {
    return (
      <>
        <header className="account-bar">
          <a className="account-brand" href="./" aria-label="Personal Ledger home">
            <img src="/ledger.svg" width="38" height="38" alt="" />
            <strong>Personal Ledger</strong>
          </a>
          <button className={`auto-sync-toggle ${syncOverview.autoSync ? 'is-on' : ''}`}
            aria-label={`Auto sync: ${syncOverview.autoSync ? 'On' : 'Off'}`}
            aria-pressed={syncOverview.autoSync}
            disabled={syncBusy}
            onClick={() => void toggleAutoSync()}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4" />
            </svg>
            <span className="auto-sync-dot" aria-hidden="true" />
            <span className="auto-sync-label">
              <span className="auto-sync-label-wide">Auto sync</span>
              <span className="auto-sync-label-mobile">Sync</span>
              <span className="auto-sync-state">{syncOverview.autoSync ? 'On' : 'Off'}</span>
            </span>
          </button>
          <div className="account-menu" ref={accountMenu}>
            <button className="account-menu-trigger" aria-label="Open account menu" aria-expanded={accountMenuOpen}
              aria-haspopup="true" onClick={() => setAccountMenuOpen((open) => !open)}>
              <span className="account-avatar" aria-hidden="true">{access.account.email.slice(0, 1).toUpperCase()}</span>
              <span className="account-email">{access.account.email}</span>
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 7.5 5 5 5-5" /></svg>
              {adminPendingCount > 0 && <span className="account-menu-badge" aria-label={`${adminPendingCount} inactive invitations`}>
                {adminPendingCount > 99 ? '99+' : adminPendingCount}
              </span>}
            </button>
            {accountMenuOpen && <div className="account-menu-panel">
              <p className="account-menu-email">{access.account.email}</p>
              {adminAllowed && <button className="account-menu-action" aria-label="Open admin"
                onClick={() => { setAccountMenuOpen(false); window.dispatchEvent(new Event('ledger-open-admin')) }}>
                Admin
                {adminPendingCount > 0 && <span className="account-menu-action-count">{adminPendingCount}</span>}
              </button>}
              <button className="account-menu-action" aria-label="Open access controls"
                onClick={() => { setAccountMenuOpen(false); setAccessOpen(true) }}>Access</button>
              <button className="account-menu-action" aria-label="Open backup and export"
                onClick={() => { setAccountMenuOpen(false); window.dispatchEvent(new Event('ledger-open-export')) }}>Backup</button>
              <button className="account-menu-action" aria-label="Refresh ledger"
                onClick={() => { setAccountMenuOpen(false); refreshLedger() }}>Refresh</button>
              <button className="account-menu-action is-destructive" aria-label="Sign out"
                disabled={busy || syncBusy || syncOverview.setupPending}
                onClick={() => { setAccountMenuOpen(false); void signOut() }}>Sign out</button>
            </div>}
          </div>
        </header>
        <dialog ref={accessDialog} className="account-dialog" aria-labelledby="access-dialog-title"
          onCancel={(event) => { event.preventDefault(); setAccessOpen(false) }}
          onClose={() => setAccessOpen(false)}>
          <div className="account-dialog-heading">
            <h2 id="access-dialog-title">Access</h2>
            <button className="text-button" aria-label="Close access controls" onClick={() => setAccessOpen(false)}>Close</button>
          </div>
          <p>Signed in as <strong>{access.account.email}</strong>. First cloud sync starts automatically after login; queued local changes are applied after cloud data is loaded.</p>
          <p className="account-private-note">This is a browser-local ledger, separate for each account. Anyone with access to this browser profile can view it. Keep a full backup somewhere separate from this device.</p>
          <section className="account-delete-data" aria-label="Delete server data">
            <h3>Delete server data</h3>
            <p>This permanently deletes this account’s cloud ledger records and loan attachment files. It does not delete this browser’s local records, your sign-in, or downloaded exports. Local records remain and could be uploaded again if you sync later.</p>
            {syncBusy && <p className="storage-note" role="status">Wait for synchronization to finish before deleting server data.</p>}
            {!deleteRequested && <button className="delete-button" disabled={deleteBusy || eraseBusy || syncBusy}
              onClick={() => { setDeleteRequested(true); setDeleteError(''); setDeleteMessage('') }}>
              Delete my server data
            </button>}
            {deleteRequested && <form onSubmit={(event) => { event.preventDefault(); void deleteServerData(access.account) }}>
              <p className="storage-note">This cannot be undone. Type <strong>DELETE</strong> to confirm.</p>
              <label htmlFor="delete-server-data-confirmation">Confirmation</label>
              <input id="delete-server-data-confirmation" autoComplete="off" value={deleteConfirmation}
                disabled={deleteBusy} onChange={(event) => setDeleteConfirmation(event.target.value)} />
              <div className="invite-admin-actions">
                <button className="delete-button" disabled={deleteBusy || eraseBusy || syncBusy || deleteConfirmation !== 'DELETE'}>
                  {deleteBusy ? 'Deleting...' : 'Permanently delete server data'}
                </button>
                <button type="button" className="secondary" disabled={deleteBusy} onClick={() => {
                  setDeleteRequested(false)
                  setDeleteConfirmation('')
                }}>Cancel</button>
              </div>
            </form>}
            {deleteError && <p className="error" role="alert">{deleteError}</p>}
            {deleteMessage && <p role="status">{deleteMessage}</p>}
          </section>
          <section className="account-delete-data" aria-label="Erase local data">
            <h3>Erase local data</h3>
            <p>This permanently erases records, attachments, pending saves and sync setup from this browser for this account. It does not change cloud data, your sign-in or downloaded exports.</p>
            {(syncBusy || syncOverview.setupPending) && <p className="storage-note" role="status">Finish or safely cancel sync setup before erasing local data.</p>}
            {!eraseRequested && <button className="delete-button"
              disabled={eraseBusy || deleteBusy || syncBusy || syncOverview.setupPending}
              onClick={() => { setEraseRequested(true); setEraseError(''); setEraseMessage('') }}>
              Erase
            </button>}
            {eraseRequested && <form onSubmit={(event) => { event.preventDefault(); void eraseLocalData(access.account) }}>
              <p className="storage-note">This cannot be undone. Type <strong>ERASE</strong> to confirm.</p>
              <label htmlFor="erase-local-data-confirmation">Confirmation</label>
              <input id="erase-local-data-confirmation" autoComplete="off" value={eraseConfirmation}
                disabled={eraseBusy} onChange={(event) => setEraseConfirmation(event.target.value)} />
              <div className="invite-admin-actions">
                <button className="delete-button" disabled={eraseBusy || deleteBusy || syncBusy
                  || syncOverview.setupPending || eraseConfirmation !== 'ERASE'}>
                  {eraseBusy ? 'Erasing...' : 'Erase local data'}
                </button>
                <button type="button" className="secondary" disabled={eraseBusy} onClick={() => {
                  setEraseRequested(false)
                  setEraseConfirmation('')
                }}>Cancel</button>
              </div>
            </form>}
            {eraseError && <p className="error" role="alert">{eraseError}</p>}
            {eraseMessage && <p role="status">{eraseMessage}</p>}
          </section>
        </dialog>
        <dialog ref={syncDialog} className="account-dialog account-sync-dialog" aria-labelledby="sync-dialog-title"
          onCancel={(event) => { event.preventDefault(); setSyncOpen(false) }}
          onClose={() => setSyncOpen(false)}>
          <div className="account-dialog-heading">
            <h2 id="sync-dialog-title">Sync</h2>
            <button className="text-button" aria-label="Close sync controls" onClick={() => setSyncOpen(false)}>Close</button>
          </div>
          <CloudSync auth={auth} account={access.account} onBusy={updateSyncBusy} onApplied={syncApplied}
            onOverview={updateSyncOverview} />
        </dialog>
        {(syncStatusVisible || logoutProcessing) && syncBusy && <p className="account-sync-lock" role="status">
          {logoutProcessing
            ? 'Erasing this account’s local data before signing out...'
            : <>Ledger is syncing with cloud. First sync keeps cloud data, then applies queued local changes. <button className="text-button" onClick={openSync}>Open sync controls</button></>}
        </p>}
        <div key={access.account.id}>
          {ledgerSuspended ? null : <div key={ledgerVersion}>
            {typeof children === 'function'
              ? children(access.account, { syncOverview, openSync, setAutoSync })
              : children}
          </div>}
        </div>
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
        {access.status !== 'checking' && <button className="text-button" disabled={busy} onClick={() => void signOut()}>
          {logoutErased ? 'Retry sign out' : 'Sign out / change account'}
        </button>}
        {allowLocalMode && <button className="secondary" disabled={busy} onClick={useLocalMode}>
          Use local mode
        </button>}
        {actionError && <p className="error" role="alert">{actionError}</p>}
        <p className="auth-note">An internet connection is required to verify access when opening the app. Financial records are kept separately for each account. First cloud sync starts automatically after login; sign-out warns before erasing local records.</p>
      </section>
    </main>
  )
}
