import { useState } from 'react'
import { errorMessage } from '../lib/errors'
import type { Account, LedgerAuth } from '../lib/auth'
import { collectLedgerExportRecords } from '../lib/ledgerExportSource'
import { ledgerCsv, ledgerPrintHtml } from '../lib/ledgerExport'
import { todayLocal } from '../lib/ledger'

interface LedgerExportProps {
  auth?: LedgerAuth
  account?: Account
}

export function LedgerExport({ auth, account }: LedgerExportProps) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  function download(blob: Blob, extension: string) {
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `personal-ledger-${todayLocal()}.${extension}`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  async function exportCsv() {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const records = await collectLedgerExportRecords(auth, account)
      download(new Blob(['\uFEFF', ledgerCsv(records)], { type: 'text/csv;charset=utf-8' }), 'csv')
      setMessage(`CSV export downloaded with ${records.length} records. This file is not restorable.`)
    } catch (reason) {
      setError(`CSV export failed. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  async function exportPdf() {
    if (busy) return
    setError('')
    setMessage('')
    const printWindow = window.open('', '_blank')
    if (!printWindow) {
      setError('PDF export could not open a print window. Allow pop-ups for this site and try again.')
      return
    }
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const records = await collectLedgerExportRecords(auth, account)
      printWindow.document.open()
      printWindow.document.write(ledgerPrintHtml(records))
      printWindow.document.close()
      printWindow.focus()
      printWindow.print()
      setMessage(`PDF view opened with ${records.length} records. Choose Save as PDF in the print dialog.`)
    } catch (reason) {
      printWindow.close()
      setError(`PDF export failed. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="ledger-export" aria-label="Ledger export options">
      <div className="ledger-export-panel">
        <p>{auth && account
          ? 'Exports include the latest server records and browser-held changes that are not yet synced.'
          : 'Exports include the records currently stored in this browser.'} PDF and CSV files are reports, not restorable backups. Loan attachment names and sizes are listed, but file contents are not included. Store exported files securely.</p>
        <div className="ledger-export-actions">
          <button className="secondary" disabled={busy} onClick={() => void exportCsv()}>
            {busy ? 'Preparing export...' : 'Download CSV'}
          </button>
          <button className="secondary" disabled={busy} onClick={() => void exportPdf()}>
            Print / Save PDF
          </button>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {message && <p className="notice" role="status">{message}</p>}
      </div>
    </section>
  )
}
