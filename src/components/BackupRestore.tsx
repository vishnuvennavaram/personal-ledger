import { useState } from 'react'
import { backupRepository } from '../lib/db'
import { errorMessage } from '../lib/errors'

interface BackupRestoreProps {
  onRestored: () => void
}

export function BackupRestore({ onRestored }: BackupRestoreProps) {
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  async function exportBackup() {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const blob = await backupRepository.export()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `personal-ledger-backup-${new Date().toISOString().slice(0, 10)}.json`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setMessage('Backup downloaded. Keep a copy somewhere separate from this device.')
    } catch (reason) {
      setError(`Backup was not created. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  async function restore() {
    if (!file || busy) return
    if (!window.confirm('Restore this backup by merging it with this browser’s records? Identical records will be skipped, and any conflicting record will stop the entire restore. Existing records will not be replaced or deleted.')) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const backup: unknown = JSON.parse(await file.text())
      const result = await backupRepository.restore(backup)
      setMessage(`Restore complete: ${result.added} record${result.added === 1 ? '' : 's'} added; ${result.skipped} identical duplicate${result.skipped === 1 ? '' : 's'} skipped. Reloading the ledger...`)
      window.setTimeout(onRestored, 1000)
    } catch (reason) {
      setError(`Restore was not completed. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="backup-tools">
      <summary>Backup &amp; Restore</summary>
      <div className="backup-panel">
        <p>Back up all ledger records, links and loan attachments. Restore merges records without replacing or deleting existing data. Backup files are unencrypted; store them securely.</p>
        <div className="backup-actions">
          <button className="secondary" disabled={busy} onClick={() => void exportBackup()}>
            {busy ? 'Working...' : 'Download full backup'}
          </button>
          <label className="backup-file">
            Choose backup file
            <input
              type="file"
              accept=".json,application/json"
              disabled={busy}
              onChange={(event) => {
                setFile(event.currentTarget.files?.[0] ?? null)
                setError('')
                setMessage('')
              }}
            />
          </label>
          <button className="secondary" disabled={!file || busy} onClick={() => void restore()}>
            Restore backup
          </button>
        </div>
        {file && <p className="backup-selected">Selected: {file.name}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {message && <p className="notice" role="status">{message}</p>}
      </div>
    </details>
  )
}
