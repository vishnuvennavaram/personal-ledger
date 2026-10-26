import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Account, LedgerAuth } from '../lib/auth'
import { createSyncControlRepository, syncSetupRepository } from '../lib/db'
import type { SyncControl, SyncSetupStatus } from '../lib/db'
import { createSyncController, withAccountSyncLock } from '../lib/syncController'
import { createSyncTransport } from '../lib/sync'
import { LEDGER_SYNC_APPLIED_EVENT } from '../lib/useSyncRefresh'
import { isCurrentLedgerDatabaseName, userDatabaseName } from '../lib/storageScope'
import { errorMessage } from '../lib/errors'

export interface CloudSyncOverview {
  pendingOperations: number
  enabled: boolean
  paused: boolean
  autoSync: boolean
  autoSyncError?: string
  setupPending: boolean
  busy: boolean
}

export function CloudSync({
  auth, account, onBusy, onApplied, onOverview,
}: {
  auth: LedgerAuth
  account: Account
  onBusy: (busy: boolean, suspendLedger?: boolean, showStatus?: boolean) => void
  onApplied: () => void
  onOverview?: (overview: CloudSyncOverview) => void
}) {
  const [state, setState] = useState<SyncControl>({ enabled: false, paused: true })
  const [counts, setCounts] = useState<SyncSetupStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [autoSyncError, setAutoSyncError] = useState('')
  const [message, setMessage] = useState('')
  const alive = useRef(true)
  const stopped = useRef(false)
  const busyRef = useRef(false)
  const autoSyncTimer = useRef<number | null>(null)
  const automaticAttempt = useRef<() => Promise<void>>(async () => {})
  const performRef = useRef(perform)
  const control = useMemo(() => createSyncControlRepository(), [])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (autoSyncTimer.current !== null) window.clearTimeout(autoSyncTimer.current)
    }
  }, [])

  const guard = useCallback(() => {
    if (!alive.current || !isCurrentLedgerDatabaseName(userDatabaseName(account.id))) {
      throw new Error('The account locked or changed. Pending changes were retained.')
    }
    if (stopped.current) throw new Error('Sync paused. Pending changes were retained.')
  }, [account.id])

  const refresh = useCallback(async () => {
    const [next, status] = await Promise.all([control.get(), syncSetupRepository.status()])
    guard()
    setState(next)
    setCounts(status)
    return next
  }, [control, guard])

  async function controller() {
    guard()
    const token = await auth.syncToken(account.id)
    guard()
    return createSyncController(account.id, createSyncTransport(
      import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, token,
    ), guard)
  }

  async function perform(action: 'sync' | 'cancel' | 'automatic-setup', automatic = false) {
    if (busyRef.current || (automatic && stopped.current)) return
    const replacesLocal = ['sync', 'automatic-setup'].includes(action)
    const suspendLedger = action === 'automatic-setup' || !automatic
    if (replacesLocal && !automatic && !window.confirm(
      `${action === 'sync' ? 'Sync saved records now?' : `Complete first sync for ${account.email}? Cloud records will stay, and only pending saved changes will be applied. Other device-only records will stay on this device.`} Unsaved forms will close. Continue?`,
    )) return
    if (!automatic) stopped.current = false
    busyRef.current = true
    setBusy(true)
    setError('')
    setMessage('')
    if (automatic) setAutoSyncError('')
    if (replacesLocal) onBusy(true, suspendLedger, !automatic || action === 'automatic-setup')
    let succeeded = false
    try {
      await withAccountSyncLock(account.id, async () => {
        const engine = await controller()
        if (action === 'automatic-setup') {
          const current = await control.get()
          if (current.setup) await engine.retrySetup(true)
          else await engine.initialize(await engine.review(), true)
          setMessage('First cloud sync completed. Cloud data was kept, queued local changes were applied, and Auto sync is on.')
          onApplied()
        } else if (action === 'cancel') {
          await engine.cancelSetup()
          setMessage('Server confirmed setup never committed and blocked its operation ID. Local ledger and pending saves are unchanged.')
        } else {
          const result = await engine.run()
          setMessage(`Sync complete. ${result.uploaded} pending saves acknowledged.`)
          if (automatic) window.dispatchEvent(new Event(LEDGER_SYNC_APPLIED_EVENT))
          else onApplied()
        }
      })
      if (action === 'sync') setAutoSyncError('')
      succeeded = true
    } catch (reason) {
      if (alive.current) {
        const detail = errorMessage(reason)
        setError(detail)
        if (automatic) setAutoSyncError(detail)
      }
    } finally {
      if (alive.current) {
        try {
          stopped.current = false
          const next = await refresh()
          onBusy(Boolean(next.setup), Boolean(next.setup), Boolean(next.setup))
        } catch (reason) {
          setError((previous) => `${previous ? `${previous} ` : ''}Could not refresh sync state. ${errorMessage(reason)}`)
          // Fail closed if the local activation state cannot be read.
          onBusy(true, suspendLedger, !automatic || action === 'automatic-setup')
        }
        setBusy(false)
        busyRef.current = false
        if (automatic && succeeded) scheduleAutomaticSync()
      }
    }
  }

  useEffect(() => {
    performRef.current = perform
  })

  const scheduleAutomaticSync = useCallback(() => {
    if (autoSyncTimer.current !== null) window.clearTimeout(autoSyncTimer.current)
    autoSyncTimer.current = window.setTimeout(() => {
      autoSyncTimer.current = null
      void automaticAttempt.current()
    }, 500)
  }, [])

  useEffect(() => {
    automaticAttempt.current = async () => {
      if (!alive.current || busyRef.current || !navigator.onLine) return
      if (stopped.current) return
      if (document.querySelector('dialog[open]')) {
        autoSyncTimer.current = window.setTimeout(() => {
          autoSyncTimer.current = null
          void automaticAttempt.current()
        }, 1000)
        return
      }
      try {
        const next = await refresh()
        if (stopped.current) return
        if (next.setup || !next.enabled) {
          await performRef.current('automatic-setup', true)
          return
        }
        if (!next.autoSync || !next.enabled || next.paused || next.setup) return
        const status = await syncSetupRepository.status()
        setCounts(status)
        if (status.pendingOperations > 0) await performRef.current('sync', true)
      } catch (reason) {
        if (!alive.current) return
        const detail = errorMessage(reason)
        setError(detail)
        setAutoSyncError(detail)
      }
    }
  }, [refresh])

  useEffect(() => {
    let disposed = false
    void Promise.all([control.get(), syncSetupRepository.status()]).then(([next, status]) => {
      if (!disposed) {
        setState(next)
        setCounts(status)
        if (next.setup) onBusy(true)
        if (next.setup || !next.enabled || (next.autoSync && !next.paused && status.pendingOperations > 0)) {
          scheduleAutomaticSync()
        }
      }
    }).catch((reason: unknown) => { if (!disposed) setError(errorMessage(reason)) })
    return () => { disposed = true }
  }, [account.id, control, onBusy, scheduleAutomaticSync])

  useEffect(() => {
    const updateQueueStatus = () => {
      void refresh().then((next) => {
        if (next.setup || !next.enabled || (next.autoSync && !next.paused)) scheduleAutomaticSync()
      }).catch((reason: unknown) => {
        const detail = errorMessage(reason)
        setError(detail)
        if (state.autoSync) setAutoSyncError(detail)
      })
    }
    const updateSyncControl = () => { void updateQueueStatus() }
    const reconnect = () => { void updateQueueStatus() }
    const logoutStarting = () => {
      stopped.current = true
      if (autoSyncTimer.current !== null) window.clearTimeout(autoSyncTimer.current)
      autoSyncTimer.current = null
    }
    const logoutCancelled = () => {
      stopped.current = false
      void updateQueueStatus()
    }
    window.addEventListener('ledger-sync-queue-changed', updateQueueStatus)
    window.addEventListener('ledger-sync-control-changed', updateSyncControl)
    window.addEventListener('online', reconnect)
    window.addEventListener('focus', updateQueueStatus)
    window.addEventListener('ledger-logout-starting', logoutStarting)
    window.addEventListener('ledger-logout-cancelled', logoutCancelled)
    return () => {
      window.removeEventListener('ledger-sync-queue-changed', updateQueueStatus)
      window.removeEventListener('ledger-sync-control-changed', updateSyncControl)
      window.removeEventListener('online', reconnect)
      window.removeEventListener('focus', updateQueueStatus)
      window.removeEventListener('ledger-logout-starting', logoutStarting)
      window.removeEventListener('ledger-logout-cancelled', logoutCancelled)
    }
  }, [account.id, refresh, scheduleAutomaticSync, state.autoSync])

  useEffect(() => {
    onOverview?.({
      pendingOperations: counts?.pendingOperations ?? 0,
      enabled: state.enabled,
      paused: state.paused,
      autoSync: state.autoSync ?? false,
      autoSyncError,
      setupPending: Boolean(state.setup),
      busy,
    })
  }, [onOverview, counts?.pendingOperations, state.enabled, state.paused, state.autoSync, autoSyncError, state.setup, busy])

  async function pause(paused: boolean) {
    if (paused) stopped.current = true
    try {
      await control.pause(paused)
      stopped.current = false
      await refresh()
      setMessage(paused ? 'Sync paused. Pending saves stay on this device.' : 'Manual sync enabled. Use Continue sync, or turn on Auto sync.')
    } catch (reason) { setError(errorMessage(reason)) }
  }

  async function setAutomatic(autoSync: boolean) {
    try {
      const next = await control.setAutomatic(autoSync)
      setState(next)
      setAutoSyncError('')
      setError('')
      setMessage(autoSync
        ? 'Auto sync is on. Saved changes sync when online.'
        : 'Auto sync is off. Pending saves stay on this device until you sync manually.')
      if (autoSync) scheduleAutomaticSync()
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  return <section className="sync-setup" aria-label="Cloud synchronization">
    <h2>Cloud synchronization</h2>
    <p role="status">{busy ? state.enabled ? 'Syncing saved changes...' : 'Preparing cloud sync from your cloud data...' : state.setup ? 'First-sync setup pending. Continue sync or safely cancel to unlock editing.' : !state.enabled ? 'Sync off' : state.paused ? 'Sync paused' : state.autoSync ? 'Auto sync on' : 'Manual sync ready'}
      {counts && ` | ${counts.pendingOperations} pending saves (last check)`}
      {state.lastSuccess && ` | Last successful sync: ${new Date(state.lastSuccess).toLocaleString()}`}</p>
    <p>{state.autoSync ? 'Saved changes sync automatically when online.' : 'Auto sync uploads are off.'} First setup runs after login: cloud data is kept, queued local changes are applied, and unqueued device-only records stay on this device. Cloud records are private to this account, not end-to-end encrypted. The last server-accepted save wins; a late offline upload can replace a newer value.</p>
    {!state.enabled && !state.setup && <button className="secondary" disabled={busy}
      onClick={() => void perform('automatic-setup', true)}>Prepare cloud sync</button>}
    {state.setup && <>
      <p>Setup is waiting to finish. The app continues the same saved operation after reconnecting. Editing is paused until setup finishes or is safely canceled.</p>
      <button disabled={busy} onClick={() => void perform('automatic-setup', true)}>Continue sync</button>
      <button disabled={busy} onClick={() => void perform('cancel')}>Cancel only if server confirms no commit</button>
    </>}
    {state.enabled && <>
      <button disabled={!state.paused || busy} onClick={() => void pause(false)}>Resume manual sync</button>
      <button disabled={state.paused} onClick={() => void pause(true)}>Pause sync</button>
      <button className="primary" disabled={busy || state.paused} onClick={() => void perform('sync')}>Continue sync</button>
      <button className="secondary" disabled={busy} aria-pressed={state.autoSync ?? false}
        onClick={() => void setAutomatic(!state.autoSync)}>{state.autoSync ? 'Turn Auto sync off' : 'Turn Auto sync on'}</button>
    </>}
    {error && <p role="alert" className="error">{error} No pending save is discarded without a validated acknowledgment or confirmed setup.</p>}
    {message && <p role="status">{message}</p>}
  </section>
}
