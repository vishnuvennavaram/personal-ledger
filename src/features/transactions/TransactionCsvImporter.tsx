import { useMemo, useState } from 'react'
import type { ChangeEvent } from 'react'
import { errorMessage } from '../../lib/errors'
import {
  parseCsv,
  previewCsvTransactions,
  MAX_TRANSACTION_IMPORT_ROWS,
  type CsvDateFormat,
  type CsvImportColumns,
  type CsvImportField,
} from '../../lib/transactionCsvImport'
import { formatMoney } from '../../lib/money'
import { ResponsiveModal } from '../../components/ui/ResponsiveModal'
import type { Transaction, TransactionInput } from '../../types/transaction'

const MAX_FILE_BYTES = 2_000_000
const PREVIEW_ROWS = 30
const fields: { key: CsvImportField; label: string; aliases: string[] }[] = [
  { key: 'date', label: 'Date', aliases: ['date', 'transaction date', 'transaction_date'] },
  { key: 'description', label: 'Description', aliases: ['description', 'memo', 'narration', 'details'] },
  { key: 'category', label: 'Category', aliases: ['category'] },
  { key: 'type', label: 'Type (income / expense)', aliases: ['type', 'transaction type'] },
  { key: 'amount', label: 'Amount in INR', aliases: ['amount (inr)', 'amount', 'amount inr'] },
]

function suggestedColumn(headers: string[], aliases: string[]): number {
  return headers.findIndex((header) => aliases.includes(header.trim().toLocaleLowerCase()))
}

function selectedDateFormat(value: string): CsvDateFormat {
  return value === 'day-first' || value === 'month-first' ? value : 'iso'
}

export function TransactionCsvImporter({ existing, onImport, onCancel }: {
  existing: Transaction[]
  onImport: (inputs: TransactionInput[]) => Promise<void>
  onCancel: () => void
}) {
  const [fileName, setFileName] = useState('')
  const [headers, setHeaders] = useState<string[]>([])
  const [rows, setRows] = useState<string[][]>([])
  const [columns, setColumns] = useState<CsvImportColumns>({
    date: -1, description: -1, category: -1, type: -1, amount: -1,
  })
  const [dateFormat, setDateFormat] = useState<CsvDateFormat>('iso')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const preview = useMemo(() => rows.length && Object.values(columns).every((column) => column >= 0)
    ? previewCsvTransactions(rows, columns, dateFormat, existing)
    : [], [columns, dateFormat, existing, rows])
  const readyCount = preview.filter((row) => row.status === 'ready').length
  const duplicateCount = preview.filter((row) => row.status === 'duplicate').length
  const invalidCount = preview.filter((row) => row.status === 'invalid').length
  const unmappedFields = fields.filter(({ key }) => columns[key] < 0).map(({ label }) => label)

  async function loadFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    setError('')
    setFileName('')
    setHeaders([])
    setRows([])
    if (!file.name.toLocaleLowerCase().endsWith('.csv')) {
      setError('Choose a CSV file.')
      return
    }
    if (file.size > MAX_FILE_BYTES) {
      setError('CSV files must be 2 MB or smaller.')
      return
    }
    setBusy(true)
    try {
      const records = parseCsv(await file.text())
      if (records.length < 2) throw new Error('CSV must include a header row and at least one transaction.')
      if (records.length - 1 > MAX_TRANSACTION_IMPORT_ROWS) {
        throw new Error(`CSV must contain no more than ${MAX_TRANSACTION_IMPORT_ROWS.toLocaleString()} transactions.`)
      }
      const nextHeaders = records[0].map((header, index) => header.trim() || `Column ${index + 1}`)
      const column = (key: CsvImportField) => suggestedColumn(
        nextHeaders, fields.find((field) => field.key === key)?.aliases ?? [],
      )
      setFileName(file.name)
      setHeaders(nextHeaders)
      setRows(records.slice(1))
      setColumns({
        date: column('date'),
        description: column('description'),
        category: column('category'),
        type: column('type'),
        amount: column('amount'),
      })
    } catch (reason) {
      setError(`Could not read CSV. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  async function importReadyRows() {
    if (busy || !readyCount) return
    setBusy(true)
    setError('')
    try {
      await onImport(preview.flatMap((row) => row.status === 'ready' && row.input ? [row.input] : []))
    } catch (reason) {
      setError(`Import failed. ${errorMessage(reason)} No transactions were added.`)
    } finally {
      setBusy(false)
    }
  }

  return <ResponsiveModal title="Import transactions" busy={busy} onCancel={onCancel} className="transaction-import-dialog">
    <div className="transaction-import-content">
      <p className="transaction-import-note">
        Import unlinked income and expense entries only. Each row needs an explicit type, date, category, description, and positive INR amount.
        Investments and recurring schedules must be managed in their owning sections.
      </p>
      <p className="transaction-import-note">
        The preview marks exact matches to skip. Importing an app-exported CSV cannot restore linked card, SIP, chit, or loan records.
        Nothing is saved until you confirm.
      </p>
      <label className="transaction-import-file">
        Choose CSV file
        <input aria-label="Choose CSV file" type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => void loadFile(event)} />
      </label>
      {fileName && <p className="form-note">Selected: {fileName}</p>}
      {headers.length > 0 && <>
        <div className="transaction-import-mapping">
          {fields.map(({ key, label }) => <label key={key}>
            {label}
            <select aria-label={`CSV column for ${label}`} value={columns[key] < 0 ? '' : String(columns[key])}
              onChange={(event) => setColumns((current) => ({ ...current, [key]: event.target.value === '' ? -1 : Number(event.target.value) }))}>
              <option value="">Choose a column</option>
              {headers.map((header, index) => <option key={`${index}-${header}`} value={index}>{header}</option>)}
            </select>
          </label>)}
          <label>
            Date format
            <select aria-label="CSV date format" value={dateFormat}
              onChange={(event) => setDateFormat(selectedDateFormat(event.target.value))}>
              <option value="iso">YYYY-MM-DD</option>
              <option value="day-first">DD/MM/YYYY</option>
              <option value="month-first">MM/DD/YYYY</option>
            </select>
          </label>
        </div>
        {unmappedFields.length > 0 && <p className="form-note transaction-import-unmapped">
          Map these required fields to continue: {unmappedFields.join(', ')}.
        </p>}
        {preview.length > 0 && <>
          <p className="transaction-import-counts" role="status">
            {readyCount} ready · {duplicateCount} duplicates skipped · {invalidCount} invalid rows skipped
          </p>
          <div className="transaction-import-preview" role="region" aria-label="CSV transaction preview" tabIndex={0}>
            <table>
              <thead><tr><th scope="col">Row</th><th scope="col">Date</th><th scope="col">Type</th>
                <th scope="col">Category / description</th><th scope="col">Amount</th><th scope="col">Status</th></tr></thead>
              <tbody>{preview.slice(0, PREVIEW_ROWS).map((item) => {
                const row = rows[item.rowNumber - 2]
                const input = item.input
                const status = item.status === 'ready' ? 'Ready'
                  : item.status === 'duplicate' ? 'Duplicate' : `Invalid · ${item.error}`
                return <tr key={item.rowNumber}>
                  <th scope="row">{item.rowNumber}</th>
                  <td>{input?.transaction_date ?? row?.[columns.date] ?? '—'}</td>
                  <td>{input?.type ?? row?.[columns.type] ?? '—'}</td>
                  <td>{input ? `${input.category} · ${input.description}` : '—'}</td>
                  <td>{input ? formatMoney(input.amount_paise) : row?.[columns.amount] ?? '—'}</td>
                  <td>{status}</td>
                </tr>
              })}</tbody>
            </table>
          </div>
          {preview.length > PREVIEW_ROWS && <p className="form-note">
            Showing the first {PREVIEW_ROWS} of {preview.length} rows. All rows are validated; confirmation imports every ready row.
          </p>}
        </>}
      </>}
      {error && <p role="alert" className="error">{error}</p>}
      <button className="primary full-width" type="button" disabled={busy || readyCount === 0} onClick={() => void importReadyRows()}>
        {busy ? 'Working...' : `Import ${readyCount} ${readyCount === 1 ? 'transaction' : 'transactions'}`}
      </button>
    </div>
  </ResponsiveModal>
}
