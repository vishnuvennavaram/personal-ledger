import { useState } from 'react'
import { syncSetupRepository } from '../lib/db'
import type { SyncSetupStatus } from '../lib/db'
import { errorMessage } from '../lib/errors'

export function SyncSetup({ email }: { email: string }) {
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<SyncSetupStatus | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [choice, setChoice] = useState<'local' | 'cloud' | ''>('')
  const [verified, setVerified] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function inspect() {
    setOpen(true)
    setBusy(true)
    setVerified(false)
    setError('')
    try {
      setStatus(await syncSetupRepository.status())
    } catch (reason) {
      setStatus(null)
      setError(errorMessage(reason))
    } finally { setBusy(false) }
  }

  async function verify() {
    if (!file || busy) return
    setBusy(true)
    setVerified(false)
    setError('')
    try {
      const input: unknown = JSON.parse(await file.text())
      const { financialRecords, attachments, attachmentBytes, pendingOperations } = await syncSetupRepository.review(input)
      setStatus({ financialRecords, attachments, attachmentBytes, pendingOperations })
      setVerified(true)
    } catch (reason) {
      setError(`Backup verification failed. ${errorMessage(reason)}`)
    } finally { setBusy(false) }
  }

  return <section className="sync-setup" aria-label="Cloud sync preparation">
    <button className="secondary" disabled={busy} onClick={() => {
      if (open) {
        setOpen(false)
        setVerified(false)
        setFile(null)
        setChoice('')
      } else void inspect()
    }}>{open ? 'Close sync preparation' : 'Prepare cloud sync'}</button>
    {open && <>
      <h2>First-sync preparation</h2>
      <p>Account: {email}. Sync is off. This review stays on this device: it does not connect to cloud storage, upload, replace records or change pending saves.</p>
      {status && <p>{status.financialRecords} financial records; {status.attachments} attachments ({status.attachmentBytes} bytes); {status.pendingOperations} pending local saves at the last check.</p>}
      <p>Download a full JSON backup using Backup &amp; Restore, keep it somewhere separate from this device, then select that file here. Verification checks every current record and attachment byte without restoring anything. Backups are unencrypted; store them securely.</p>
      <label>Backup to verify
        <input type="file" accept=".json,application/json" disabled={busy} onChange={(event) => {
          setFile(event.currentTarget.files?.[0] ?? null)
          setVerified(false)
          setError('')
        }} />
      </label>
      <button className="secondary" disabled={!file || busy} onClick={() => void verify()}>{busy ? 'Checking...' : 'Verify full backup'}</button>
      {verified && <p role="status">Backup matches the complete local ledger at this check, including attachment bytes. New edits require a fresh backup and verification. This is not a recovery test on another device.</p>}
      <fieldset disabled={busy}>
        <legend>If both this device and the cloud already have records</legend>
        <label><input type="radio" name="first-sync-source" checked={choice === 'local'} onChange={() => setChoice('local')} /> Keep this device&apos;s complete ledger</label>
        <label><input type="radio" name="first-sync-source" checked={choice === 'cloud'} onChange={() => setChoice('cloud')} /> Keep the complete cloud ledger</label>
      </fieldset>
      {choice && <p>{choice === 'local'
        ? 'Future setup would replace the cloud ledger with all records and attachments on this device, including unchanged records. Cloud-only records would be removed.'
        : 'Future setup would replace the ledger on this device with the cloud ledger. Local-only records and pending saves would be discarded only after explicit confirmation.'} This is a preview only; no replacement is authorized or performed.</p>}
      <p>This local-only preview does not activate sync and is not saved as consent. Use the Cloud synchronization controls above to review both ledgers, verify both backups and give final confirmation. After activation, the last server-accepted save wins; a later offline upload can overwrite an earlier save.</p>
      <button className="secondary" disabled={busy} onClick={() => void inspect()}>Refresh local status</button>
      {error && <p className="error" role="alert">{error}</p>}
    </>}
  </section>
}
