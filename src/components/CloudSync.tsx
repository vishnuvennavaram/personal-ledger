import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Account, LedgerAuth } from '../lib/auth'
import { createSyncControlRepository, exportSyncBackup, syncSetupRepository } from '../lib/db'
import type { SyncControl, SyncSetupStatus } from '../lib/db'
import { createSyncController, withAccountSyncLock } from '../lib/syncController'
import type { FirstSyncReview } from '../lib/syncController'
import { createSyncTransport } from '../lib/sync'
import { isCurrentLedgerDatabaseName, userDatabaseName } from '../lib/storageScope'
import { errorMessage } from '../lib/errors'

export interface CloudSyncOverview {
  pendingOperations: number
  enabled: boolean
  paused: boolean
  setupPending: boolean
  busy: boolean
}

export function CloudSync({
  auth, account, onBusy, onApplied, onOverview,
}: {
  auth: LedgerAuth
  account: Account
  onBusy: (busy: boolean) => void
  onApplied: () => void
  onOverview?: (overview: CloudSyncOverview) => void
}) {
  const [state, setState] = useState<SyncControl>({ enabled: false, paused: true })
  const [counts, setCounts] = useState<SyncSetupStatus | null>(null)
  const [review, setReview] = useState<FirstSyncReview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const alive = useRef(true)
  const stopped = useRef(false)
  const control = useMemo(() => createSyncControlRepository(), [])

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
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

  useEffect(() => {
    let disposed = false
    void Promise.all([createSyncControlRepository().get(), syncSetupRepository.status()]).then(([next, status]) => {
      if (!disposed) { setState(next); setCounts(status); if (next.setup) onBusy(true) }
    }).catch((reason: unknown) => { if (!disposed) setError(errorMessage(reason)) })
    return () => { disposed = true }
  }, [account.id, onBusy])

  useEffect(() => {
    const updateQueueStatus = () => {
      void refresh().catch((reason: unknown) => setError(errorMessage(reason)))
    }
    window.addEventListener('ledger-sync-queue-changed', updateQueueStatus)
    return () => window.removeEventListener('ledger-sync-queue-changed', updateQueueStatus)
  }, [account.id, refresh])

  async function controller() {
    guard()
    const token = await auth.syncToken(account.id)
    guard()
    return createSyncController(account.id, createSyncTransport(
      import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, token,
    ), guard)
  }

  async function perform(action: 'review' | 'initialize' | 'retry' | 'sync' | 'cancel') {
    if (busy) return
    const replacesLocal = ['initialize', 'retry', 'sync'].includes(action)
    if (replacesLocal && !window.confirm(
      `${action === 'sync' ? 'Sync saved records now?' : `Complete first sync for ${account.email}? Cloud records will stay, and only pending saved changes will be applied. Other device-only records will stay on this device.`} Unsaved forms will close. Continue?`,
    )) return
    stopped.current = false
    setBusy(true)
    setError('')
    setMessage('')
    if (replacesLocal) onBusy(true)
    try {
      await withAccountSyncLock(account.id, async () => {
        const engine = await controller()
        if (action === 'review') {
          setReview(await engine.review())
          setMessage('Cloud and pending changes reviewed. Device-only records will stay on this device.')
        } else if (action === 'initialize') {
          if (!review) throw new Error('Prepare a cloud sync review before continuing.')
          await engine.initialize(review)
          setReview(null)
          setMessage('First sync completed. Manual synchronization is paused until you resume.')
          onApplied()
        } else if (action === 'retry') {
          await engine.retrySetup()
          setReview(null)
          setMessage('First sync completed. Manual synchronization is paused until you resume.')
          onApplied()
        } else if (action === 'cancel') {
          await engine.cancelSetup()
          setReview(null)
          setMessage('Server confirmed setup never committed and blocked its operation ID. Local ledger and pending saves are unchanged.')
        } else {
          const result = await engine.run()
          setMessage(`Sync complete. ${result.uploaded} pending saves acknowledged. Ledger reloaded.`)
          onApplied()
        }
      })
    } catch (reason) {
      if (alive.current) setError(errorMessage(reason))
    } finally {
      if (alive.current) {
        try {
          stopped.current = false
          const next = await refresh()
          onBusy(Boolean(next.setup))
        } catch (reason) {
          setError((previous) => `${previous ? `${previous} ` : ''}Could not refresh sync state. ${errorMessage(reason)}`)
          // Fail closed if the local activation state cannot be read.
          onBusy(true)
        }
        setBusy(false)
      }
    }
  }

  useEffect(() => {
    onOverview?.({
      pendingOperations: counts?.pendingOperations ?? 0,
      enabled: state.enabled,
      paused: state.paused,
      setupPending: Boolean(state.setup),
      busy,
    })
  }, [onOverview, counts?.pendingOperations, state.enabled, state.paused, state.setup, busy])

  async function pause(paused: boolean) {
    if (paused) stopped.current = true
    try {
      await control.pause(paused)
      stopped.current = false
      await refresh()
      setMessage(paused ? 'Sync paused. Pending saves stay on this device.' : 'Manual sync enabled. Use Sync now / Retry; nothing uploads automatically.')
    } catch (reason) { setError(errorMessage(reason)) }
  }

  async function download(which: 'local' | 'cloud') {
    if (!review) return
    try {
      const blob = await exportSyncBackup(review[which])
      guard()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `personal-ledger-${which}-${new Date().toISOString().slice(0, 10)}.json`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (reason) { setError(`Backup download failed. ${errorMessage(reason)}`) }
  }

  return <section className="sync-setup" aria-label="Cloud synchronization">
    <h2>Cloud synchronization</h2>
    <p role="status">{busy ? 'Working...' : state.setup ? 'First-sync setup pending. Editing is locked until retry or safe cancellation.' : !state.enabled ? 'Sync off' : state.paused ? 'Sync paused' : 'Manual sync ready'}
      {counts && ` | ${counts.pendingOperations} pending saves (last check)`}
      {state.lastSuccess && ` | Last successful sync: ${new Date(state.lastSuccess).toLocaleString()}`}</p>
    <p>No automatic uploads. Cloud records are private to this account, not end-to-end encrypted. The last server-accepted save wins; a late offline upload can replace a newer value. Unsent records stay on this device.</p>
    {!state.enabled && !state.setup && <button className="secondary" disabled={busy} onClick={() => void perform('review')}>Prepare cloud sync</button>}
    {review && !state.setup && <>
      <p>Cloud: {review.cloud.length} records including files. Pending saved changes: {review.pending.length}. Device-only records not in the pending list: {review.deviceOnlyRecords} (stay on this device and are not uploaded).</p>
      <button disabled={busy} onClick={() => void download('local')}>Download reviewed device backup</button>
      <button disabled={busy} onClick={() => void download('cloud')}>Download reviewed cloud backup</button>
      <p>Backups are optional. The app checks for changes again before applying this review.</p>
      <button className="primary" disabled={busy} onClick={() => void perform('initialize')}>Keep cloud and apply pending saves</button>
    </>}
    {state.setup && <>
      <p>Setup is waiting to finish. Retry uses the same saved changes if a connection was lost. Editing is paused until setup finishes or is safely canceled.</p>
      <button disabled={busy} onClick={() => void perform('retry')}>Retry first-sync setup</button>
      <button disabled={busy} onClick={() => void perform('cancel')}>Cancel only if server confirms no commit</button>
    </>}
    {state.enabled && <>
      <button disabled={!state.paused || busy} onClick={() => void pause(false)}>Resume manual sync</button>
      <button disabled={state.paused} onClick={() => void pause(true)}>Pause sync</button>
      <button className="primary" disabled={busy || state.paused} onClick={() => void perform('sync')}>Sync now / Retry</button>
    </>}
    <button disabled={busy} onClick={() => {
      stopped.current = false
      void refresh().then((next) => onBusy(Boolean(next.setup))).catch((reason: unknown) => setError(errorMessage(reason)))
    }}>Refresh sync status</button>
    {error && <p role="alert" className="error">{error} No pending save is discarded without a validated acknowledgment or confirmed setup.</p>}
    {message && <p role="status">{message}</p>}
  </section>
}
