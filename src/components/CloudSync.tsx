import { useEffect, useRef, useState } from 'react'
import type { Account, LedgerAuth } from '../lib/auth'
import { createSyncControlRepository, exportSyncBackup, syncSetupRepository } from '../lib/db'
import type { SyncControl, SyncSetupStatus } from '../lib/db'
import { createSyncController, withAccountSyncLock } from '../lib/syncController'
import type { FirstSyncReview } from '../lib/syncController'
import { createSyncTransport } from '../lib/sync'
import { isCurrentLedgerDatabaseName, userDatabaseName } from '../lib/storageScope'
import { errorMessage } from '../lib/errors'
import { SyncSetup } from './SyncSetup'

export function CloudSync({ auth, account, onBusy, onApplied }: {
  auth: LedgerAuth; account: Account; onBusy: (busy: boolean) => void; onApplied: () => void
}) {
  const [state, setState] = useState<SyncControl>({ enabled: false, paused: true })
  const [counts, setCounts] = useState<SyncSetupStatus | null>(null)
  const [review, setReview] = useState<FirstSyncReview | null>(null)
  const [source, setSource] = useState<'local' | 'cloud' | ''>('')
  const [localFile, setLocalFile] = useState<File | null>(null)
  const [cloudFile, setCloudFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const alive = useRef(true)
  const stopped = useRef(false)
  const control = createSyncControlRepository()

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  function guard() {
    if (!alive.current || !isCurrentLedgerDatabaseName(userDatabaseName(account.id))) {
      throw new Error('The account locked or changed. Pending changes were retained.')
    }
    if (stopped.current) throw new Error('Sync paused. Pending changes were retained.')
  }

  async function refresh() {
    const [next, status] = await Promise.all([control.get(), syncSetupRepository.status()])
    guard()
    setState(next)
    setCounts(status)
    return next
  }

  useEffect(() => {
    let disposed = false
    void Promise.all([createSyncControlRepository().get(), syncSetupRepository.status()]).then(([next, status]) => {
      if (!disposed) { setState(next); setCounts(status); if (next.setup) onBusy(true) }
    }).catch((reason: unknown) => { if (!disposed) setError(errorMessage(reason)) })
    return () => { disposed = true }
  }, [account.id, onBusy])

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
      `${action === 'sync' ? 'Sync saved records now?' : `Complete first sync for ${account.email}? ${source === 'local' ? 'The complete device ledger will replace cloud records.' : source === 'cloud' ? 'The complete cloud ledger will replace this device.' : 'Retry the exact previously confirmed replacement.'}`} Unsaved forms will close. Saved records and attachments may be replaced according to the reviewed choice. Continue?`,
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
          setSource('')
          setLocalFile(null)
          setCloudFile(null)
          setMessage('Both ledgers downloaded and validated. Download and reselect both backups before final confirmation.')
        } else if (action === 'initialize') {
          if (!review || !source || !localFile || !cloudFile) throw new Error('Select a ledger and both matching backups before activation.')
          const [localBackup, cloudBackup]: unknown[] = await Promise.all([
            localFile.text().then((text) => JSON.parse(text) as unknown),
            cloudFile.text().then((text) => JSON.parse(text) as unknown),
          ])
          await engine.initialize(review, source, localBackup, cloudBackup)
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
      <p>Device: {review.local.length} records including files. Cloud: {review.cloud.length} records including files. Empty ledgers still require explicit selection. Setup replaces a complete ledger; it does not merge.</p>
      <button disabled={busy} onClick={() => void download('local')}>Download reviewed device backup</button>
      <button disabled={busy} onClick={() => void download('cloud')}>Download reviewed cloud backup</button>
      <p>Keep both unencrypted backups securely off this device. Select each downloaded file below to verify all records and attachment bytes. New changes invalidate this review.</p>
      <label>Reviewed device backup<input type="file" accept=".json,application/json" disabled={busy} onChange={(event) => setLocalFile(event.currentTarget.files?.[0] ?? null)} /></label>
      <label>Reviewed cloud backup<input type="file" accept=".json,application/json" disabled={busy} onChange={(event) => setCloudFile(event.currentTarget.files?.[0] ?? null)} /></label>
      <fieldset disabled={busy}><legend>Which complete ledger should be kept?</legend>
        <label><input type="radio" name="activate-sync-source" checked={source === 'local'} onChange={() => setSource('local')} /> Keep device ledger; remove cloud-only records</label>
        <label><input type="radio" name="activate-sync-source" checked={source === 'cloud'} onChange={() => setSource('cloud')} /> Keep cloud ledger; discard local-only records and pending saves</label>
      </fieldset>
      <button className="primary" disabled={busy || !source || !localFile || !cloudFile} onClick={() => void perform('initialize')}>Confirm replacement and enable sync</button>
    </>}
    {state.setup && <>
      <p>Confirmed source: {state.setup.source}. Retry preserves the original operation ID even if the server response was lost. Editing is blocked to preserve the reviewed checkpoint.</p>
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
    {!state.enabled && !state.setup && <SyncSetup email={account.email} />}
  </section>
}
