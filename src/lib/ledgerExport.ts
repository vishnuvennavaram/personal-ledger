import type { LocalSyncRecord, PendingLedgerWrite } from './db'
import type { CloudSnapshot } from './sync'
import { amountForInput } from './money'
import { spreadsheetCell } from './csv'

const collectionLabels: Record<LocalSyncRecord['collection'], string> = {
  transactions: 'Transactions',
  loans: 'P2P loans',
  loanDocuments: 'Loan attachments',
  creditCards: 'Credit cards',
  cardPayments: 'Card payments',
  equityContributions: 'SIP contributions',
  equityPortfolio: 'SIP portfolio',
  homeLoans: 'Home and personal loans',
  chits: 'Chits',
  insurancePolicies: 'Insurance policies',
}

function key(collection: string, id: string) {
  return JSON.stringify([collection, id])
}

export function mergeLedgerExportRecords(
  local: LocalSyncRecord[],
  cloud: LocalSyncRecord[],
  snapshot: CloudSnapshot,
  pending: PendingLedgerWrite[],
): LocalSyncRecord[] {
  const cloudKeys = new Set(snapshot.records.map((record) => key(record.collection, record.record_id)))
  const records = new Map(cloud.map((entry) => [key(entry.collection, String(entry.record.id)), entry]))
  const locallyChanged = new Set<string>()
  const locallyDeleted = new Set<string>()

  for (const operation of pending) {
    for (const change of operation.changes) {
      const recordKey = key(change.collection, change.record_id)
      locallyChanged.add(recordKey)
      if (change.deleted) locallyDeleted.add(recordKey)
      else locallyDeleted.delete(recordKey)
    }
    for (const attachment of operation.attachments ?? []) {
      const recordKey = key('loanDocuments', attachment.recordId)
      locallyChanged.add(recordKey)
      if (attachment.document) locallyDeleted.delete(recordKey)
      else locallyDeleted.add(recordKey)
    }
  }

  for (const entry of local) {
    const recordKey = key(entry.collection, String(entry.record.id))
    if (locallyChanged.has(recordKey) || !cloudKeys.has(recordKey)) records.set(recordKey, entry)
  }
  for (const recordKey of locallyDeleted) records.delete(recordKey)

  return [...records.values()]
}

function exportValue(value: unknown, field = ''): unknown {
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return { attachmentBytesIncluded: false, type: value.type, size: value.size }
  }
  if (Array.isArray(value)) return value.map((item) => exportValue(item))
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([name, child]) => {
      if (name === 'file' && typeof Blob !== 'undefined' && child instanceof Blob) {
        return [name, exportValue(child)]
      }
      return [name.endsWith('_paise') ? name.replace(/_paise$/, '_INR') : name, exportValue(child, name)]
    }))
  }
  if (typeof value === 'number' && field.endsWith('_paise')) return amountForInput(value)
  return value
}

function dateFor(record: Record<string, unknown>) {
  for (const field of ['transaction_date', 'date', 'start_date', 'month', 'created_at']) {
    const value = record[field]
    if (typeof value === 'string') return value
  }
  return ''
}

function titleFor(record: Record<string, unknown>) {
  for (const field of ['description', 'name', 'fund_name']) {
    const value = record[field]
    if (typeof value === 'string') return value
  }
  return ''
}

function detailsFor(record: Record<string, unknown>) {
  return JSON.stringify(exportValue(record))
}

export function ledgerCsv(records: LocalSyncRecord[]): string {
  const rows = [
    ['Section', 'Record ID', 'Date', 'Description', 'Details'],
    ...records.map(({ collection, record }) => [
      collectionLabels[collection],
      String(record.id),
      dateFor(record),
      titleFor(record),
      detailsFor(record),
    ]),
  ]
  return rows.map((row) => row.map((value) => spreadsheetCell(value)).join(',')).join('\r\n')
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

export function ledgerPrintHtml(records: LocalSyncRecord[], exportedAt = new Date()): string {
  const rows = records.map(({ collection, record }) => `<tr>
    <td>${escapeHtml(collectionLabels[collection])}</td>
    <td>${escapeHtml(String(record.id))}</td>
    <td>${escapeHtml(dateFor(record))}</td>
    <td>${escapeHtml(titleFor(record))}</td>
    <td><code>${escapeHtml(detailsFor(record))}</code></td>
  </tr>`).join('')
  const date = escapeHtml(exportedAt.toLocaleString())
  return `<!doctype html><html><head><meta charset="utf-8"><title>Personal Ledger export</title>
    <style>
      @page { size: landscape; margin: 12mm; }
      body { font: 10px Arial, sans-serif; color: #17231b; }
      h1 { font-size: 18px; margin: 0 0 4px; }
      p { color: #58645c; margin: 0 0 14px; }
      table { width: 100%; border-collapse: collapse; table-layout: fixed; }
      th, td { border: 1px solid #cbd3cc; padding: 5px; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
      th { background: #edf2ec; }
      th:nth-child(1) { width: 13%; } th:nth-child(2) { width: 13%; }
      th:nth-child(3) { width: 12%; } th:nth-child(4) { width: 18%; }
      th:nth-child(5) { width: 44%; }
      code { white-space: pre-wrap; font: 8px ui-monospace, monospace; }
      thead { display: table-header-group; } tr { break-inside: avoid; }
    </style></head><body><h1>Personal Ledger export</h1>
    <p>Exported ${date}. This report is not restorable. Loan attachment bytes are not included.</p>
    <table><thead><tr><th>Section</th><th>Record ID</th><th>Date</th><th>Description</th><th>Details</th></tr></thead>
    <tbody>${rows}</tbody></table></body></html>`
}
