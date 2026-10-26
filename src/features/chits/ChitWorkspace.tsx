import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { Chit, ChitInput } from '../../types/chit'
import { chitRepository } from '../../lib/db'
import { chitEndDate, chitMonthlyTotal, chitMonths, chitNetPayout, chitPaymentMonth, chitPayoutForecast, chitSchedule, parseChitAmount, parseChitRows } from '../../lib/chits'
import { errorMessage } from '../../lib/errors'
import { formatDate, todayLocal } from '../../lib/ledger'
import { amountForInput, formatCompactRupees, parseAmount } from '../../lib/money'
import { AmountInput } from '../../components/AmountInput'
import { ReloadButton } from '../../components/ReloadButton'
import { InfoDisclosure } from '../../components/InfoDisclosure'
import { LoanDialog } from '../loans/LoanForms'
import '../loans/loans.css'
import '../equity/equity.css'
import './chits.css'

function ChitForm({ chit, busy, onSave }: {
  chit?: Chit; busy: boolean; onSave: (input: ChitInput) => Promise<void>
}) {
  const [name, setName] = useState(chit?.name ?? '')
  const [expectedPayout, setExpectedPayout] = useState(chit?.expected_payout_paise === undefined
    ? '' : amountForInput(chit.expected_payout_paise))
  const [expectedCharges, setExpectedCharges] = useState(amountForInput(chit?.expected_charges_paise ?? 0))
  const [rows, setRows] = useState(chit ? chitSchedule(chit).map((entry) => ({
    month: entry.month, amount: amountForInput(entry.amount_paise),
  })) : [])
  const [count, setCount] = useState(chit ? String(chitSchedule(chit).length) : '')
  const [importText, setImportText] = useState('')
  const start = rows[0]?.month ?? ''
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')

  function resize(value: string) {
    setCount(value)
    setError('')
    const length = Number(value)
    if (!/^\d+$/.test(value) || length < 1 || length > 1200) return
    try {
      const months = chitMonths(start || todayLocal().slice(0, 7), length)
      setRows((current) => months.map((month, index) => ({ month, amount: current[index]?.amount ?? '' })))
    } catch (reason) { setError(errorMessage(reason)) }
  }

  function changeStart(value: string) {
    setError('')
    if (!value) {
      setRows((current) => current.map((row) => ({ ...row, month: '' })))
      return
    }
    try {
      const months = chitMonths(value, rows.length)
      setRows((current) => current.map((row, index) => ({ ...row, month: months[index] })))
    } catch (reason) { setError(errorMessage(reason)) }
  }

  function importRows() {
    setError('')
    try {
      if (!/^\d+$/.test(count)) throw new Error('Enter the number of months before importing.')
      chitMonths(start || todayLocal().slice(0, 7), Number(count))
      setRows(parseChitRows(importText, Number(count)))
    } catch (reason) { setError(`Not imported. ${errorMessage(reason)} The existing table is unchanged.`) }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    try {
      if (!confirmed) throw new Error('Confirm the automatic chit investment assumption before saving.')
      const months = chitMonths(start, Number(count))
      if (rows.length !== months.length || rows.some((row, index) => row.month !== months[index])) {
        throw new Error('Generate the matching number of consecutive installment rows before saving.')
      }
      const installments = rows.map((row, index) => {
        try { return { month: row.month, amount_paise: parseChitAmount(row.amount) } }
        catch (reason) { throw new Error(`EMI ${index + 1}: ${errorMessage(reason)}`) }
      })
      const firstPayment = installments.find((entry) => entry.amount_paise > 0)
      if (!firstPayment) throw new Error('Enter at least one positive EMI amount for the chit.')
      await onSave({
        name, start_month: start, end_month: months.at(-1)!,
        monthly_amount_paise: firstPayment.amount_paise,
        overrides: installments,
        payouts: chit?.payouts ?? [],
        expected_payout_paise: expectedPayout.trim() ? parseAmount(expectedPayout) : undefined,
        expected_charges_paise: parseChitAmount(expectedCharges),
      })
    } catch (reason) {
      setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`)
    }
  }

  return <form className="equity-form" noValidate onSubmit={(event) => void submit(event)}>
    <fieldset disabled={busy}>
      <label htmlFor="chit-name">Chit name</label>
      <input id="chit-name" value={name} maxLength={100} onChange={(event) => setName(event.target.value)} />
      <label htmlFor="chit-expected-payout">Total expected payout before charges (INR)</label>
      <AmountInput id="chit-expected-payout" inputMode="decimal" value={expectedPayout} placeholder="Enter when known"
        onChange={(event) => setExpectedPayout(event.target.value)} />
      <label htmlFor="chit-expected-charges">Expected charges (INR)</label>
      <AmountInput id="chit-expected-charges" inputMode="decimal" value={expectedCharges}
        onChange={(event) => setExpectedCharges(event.target.value)} />
      <label htmlFor="chit-month-count">Number of months</label>
      <input id="chit-month-count" type="number" min="1" max="1200" step="1" value={count} onChange={(event) => resize(event.target.value)} />
      {!!rows.length && <>
        <div className="loan-table-scroll" role="region" aria-label="Chit installment inputs" tabIndex={0}>
          <table className="loan-table chit-input-table">
            <thead><tr><th scope="col">No.</th><th scope="col">EMI (INR)</th><th scope="col">Month / year</th></tr></thead>
            <tbody>{rows.map((row, index) => <tr key={index}>
              <th scope="row">{index + 1}</th>
              <td><AmountInput aria-label={`EMI ${index + 1} (INR)`} placeholder={`EMI ${index + 1}`} inputMode="decimal" value={row.amount}
                onChange={(event) => setRows((current) => current.map((entry, position) => position === index ? { ...entry, amount: event.target.value } : entry))} /></td>
              <td><input aria-label={`Month / year ${index + 1}`} type="month" min="1000-01" max="9999-12" value={row.month}
                readOnly={index !== 0} onChange={(event) => changeStart(event.target.value)} /></td>
            </tr>)}</tbody>
          </table>
        </div>
        <p className="loan-muted">Set the first month in row 1; later months fill automatically. Enter every EMI, or zero for no payment.</p>
        <details><summary>Paste rows extracted in chat</summary>
          <label htmlFor="chit-import">Extracted installment rows</label>
          <textarea id="chit-import" rows={5} value={importText} onChange={(event) => setImportText(event.target.value)}
            placeholder={'2026-10 | 10000\n2026-11 | 9500'} />
          <p className="loan-muted">One row per month: YYYY-MM | amount in rupees (or tab-separated). No header. Import replaces the table after validation; review before saving.</p>
          <button className="secondary" type="button" onClick={importRows}>Fill table from pasted rows</button>
        </details>
      </>}
      <label className="chit-consent"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
        I understand installments through the current month are assumed paid and posted as investments on the first day of each month.
        Editing the table recalculates that history. Future installments are projections only.
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary full-width" type="submit">{busy ? 'Saving...' : 'Save chit'}</button>
    </fieldset>
  </form>
}

function CloseChitForm({ chit, busy, onClose }: {
  chit: Chit; busy: boolean; onClose: (amount: number, date: string, charges: number, earlyApproved: boolean) => Promise<void>
}) {
  const recorded = chit.payouts.reduce((sum, entry) => sum + entry.amount_paise, 0)
  const [amount, setAmount] = useState(chit.expected_payout_paise !== undefined
    ? amountForInput(chit.expected_payout_paise) : recorded ? amountForInput(recorded) : '')
  const [date, setDate] = useState(todayLocal())
  const [charges, setCharges] = useState(amountForInput(chit.expected_charges_paise ?? 0))
  const [earlyApproved, setEarlyApproved] = useState(false)
  const early = date < chitEndDate(chit)
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    try {
      if (!confirmed) throw new Error('Approve the payout and permanent removal before closing.')
      if (early && !earlyApproved) throw new Error('Approve stopping remaining installments before closing early.')
      const gross = parseAmount(amount)
      const fee = parseChitAmount(charges)
      chitNetPayout(gross, fee)
      await onClose(gross, date, fee, early && earlyApproved)
    } catch (reason) {
      setError(`Not closed. ${errorMessage(reason)} Your entries are still here.`)
    }
  }
  return <form noValidate onSubmit={(event) => void submit(event)}>
    <fieldset disabled={busy}>
      <p>Close <strong>{chit.name}</strong>, ending {formatDate(chitEndDate(chit))}.</p>
      <p className="loan-muted">Confirm the gross payout across the entire chit, including early payouts, before charges.
        Only the gross payout minus closure charges is recorded as income. Charges are not posted again as expenses.</p>
      <label htmlFor="chit-close-amount">Gross payout before charges (INR)</label>
      <AmountInput id="chit-close-amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
      <label htmlFor="chit-close-charges">Charges taken at closure (INR)</label>
      <AmountInput id="chit-close-charges" inputMode="decimal" value={charges} onChange={(event) => setCharges(event.target.value)} />
      <label htmlFor="chit-close-date">Closure / income date</label>
      <input id="chit-close-date" type="date" min={`${chit.start_month}-01`} max={todayLocal()} value={date}
        onChange={(event) => { setDate(event.target.value); setEarlyApproved(false) }} />
      {early && <>
        <p className="error" role="alert">Early closure: this chit has installments scheduled until {formatDate(chitEndDate(chit))}.
          Closing now permanently removes the chit and all its investment history and stops all future projections.
          If you are still paying installments, cancel and use Edit chit to change the EMI table instead.</p>
        <label className="chit-consent"><input type="checkbox" checked={earlyApproved} onChange={(event) => setEarlyApproved(event.target.checked)} />
          I approve early closure and stopping all remaining installment projections.
        </label>
      </>}
      <label className="chit-consent"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
        I approve recording the net payout after charges as Chit payout income and permanently deleting this chit, its details, and all its investment transactions.
        Only the income record will remain. There is no undo.
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="delete-button full-width" type="submit">{busy ? 'Closing...' : 'Approve and close chit'}</button>
    </fieldset>
  </form>
}

export function ChitWorkspace({ onTransactionsChanged }: { onTransactionsChanged: () => void }) {
  const [chits, setChits] = useState<Chit[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<{ kind: 'edit' | 'close'; chit?: Chit } | null>(null)
  const month = chitPaymentMonth()
  const monthLabel = new Intl.DateTimeFormat('en-IN', { month: 'short' })
    .format(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1))
  const payoutForecast = chitPayoutForecast(chits)
  const load = useCallback(() => chitRepository.list().then((records) => {
    setChits(records)
    onTransactionsChanged()
  }).catch((reason: unknown) => {
    setLoadError(`Could not load Chits. ${errorMessage(reason)} Saved records have not been cleared.`)
  }).finally(() => setLoading(false)), [onTransactionsChanged])
  useEffect(() => { void load() }, [load])
  function reload() {
    setNotice('')
    setLoading(true)
    setLoadError('')
    void load()
  }
  async function save(input: ChitInput) {
    if (busy) return
    setBusy(true)
    try {
      const saved = await chitRepository.save(input, editor?.chit)
      setChits((current) => [...current.filter((chit) => chit.id !== saved.id), saved])
      setEditor(null)
      setNotice('Chit saved. Installments through this month are recorded as investments.')
      onTransactionsChanged()
    } finally { setBusy(false) }
  }
  async function close(amount: number, date: string, charges: number, earlyApproved: boolean) {
    const chit = editor?.chit
    if (busy || !chit) return
    setBusy(true)
    try {
      await chitRepository.close(chit, amount, date, charges, earlyApproved)
      setChits((current) => current.filter((entry) => entry.id !== chit.id))
      setEditor(null)
      setNotice('Chit closed. Payout income saved; chit details and investment history permanently removed.')
      onTransactionsChanged()
    } finally { setBusy(false) }
  }
  return <section className="equity-workspace chit-workspace" aria-labelledby="chits-title">
    <div className="welcome"><div className="page-heading-content">
      <div className="page-heading">
        <div className="chit-title-info"><h1 id="chits-title">Chits</h1>
          <InfoDisclosure className="compact-info">
            <summary>About Chits</summary>
            <div className="info-content">
              <p>Monthly chit investments, a table of individual EMI amounts, and approved payouts after closure charges.</p>
              <p>For help reading a chit image, attach it in this chat, then confirm the extracted name, months, and installment amounts here.
                This app does not upload images or call an AI service.</p>
              <p>The monthly totals combine investment installments across all matching chits. These are not consumed expenses.
                The payment summary shows this month through the 5th, then the following month from the 6th.
                This is a display cutoff, not bank confirmation. Investment posting dates remain the first of each month.</p>
              <p>Payout projections show expected gross payout minus charges in the scheduled completion month.
                The forecast covers this month and the next two. Income is recorded only after you approve closure.</p>
              <p>Each chit lists its expected payout before charges. Completed installments include months before this month through the 5th,
                and this month from the 6th, excluding zero-amount installments. The close icon opens payout approval before closing and removing the chit.</p>
            </div>
          </InfoDisclosure>
        </div>
        <ReloadButton label="Reload chits" disabled={loading || busy || editor !== null} onClick={reload} />
      </div>
    </div></div>
    {notice && <p className="notice" role="status">{notice}</p>}
    {loading ? <p role="status">Opening chits...</p> : loadError ? <p className="error" role="alert">{loadError}</p> : <>
      <section className="chit-summary" aria-label="Monthly chit payments">
        <p>{monthLabel} - Amount to pay: <strong>{formatCompactRupees(chitMonthlyTotal(chits, month))}</strong></p>
      </section>
      {payoutForecast.length > 0 && <section className="card equity-panel" aria-label="Upcoming chit payouts">
        <h2>Projected payouts</h2>
        {payoutForecast.map((group) => <div className="chit-payout-month" key={group.month}>
          <h3>{new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' })
            .format(new Date(`${group.month}-01T00:00:00Z`))} - {group.entries.map((chit, index) => <span key={index}>
              {index > 0 && ' + '}
              {chit.expected_payout_paise === undefined
                ? <span className="loan-muted">Payout not entered</span>
                : <strong>{formatCompactRupees(chitNetPayout(chit.expected_payout_paise, chit.expected_charges_paise ?? 0))}</strong>}
              {' '}({chit.name})
            </span>)}</h3>
        </div>)}
      </section>}
      <div className="section-heading"><h2>Your chits</h2>
        <button className="primary" onClick={() => { setNotice(''); setEditor({ kind: 'edit' }) }}>Add chit</button>
      </div>
      {!chits.length && <p>No chits yet. Add a chit name and number of months, then fill its EMI table.</p>}
      {chits.map((chit) => {
        const rows = chitSchedule(chit)
        const completed = rows.filter((row) => row.month < month && row.amount_paise > 0).length
        return <section className="card chit-list-item" key={chit.id} aria-label={chit.name}>
          <div className="chit-item-line">
            <h2 title={chit.name}>{chit.name}</h2>
            <span aria-hidden="true">-</span>
            <strong className="chit-gross-payout" title="Expected payout before charges">{chit.expected_payout_paise === undefined
              ? 'Not entered' : formatCompactRupees(chit.expected_payout_paise)}</strong>
            <div className="chit-item-actions">
              <button className="text-button chit-icon-button" aria-label="Edit chit" title={`Edit ${chit.name}`}
                onClick={() => setEditor({ kind: 'edit', chit })}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" /></svg>
              </button>
              <button className="text-button danger chit-icon-button" aria-label="Close chit" title={`Close ${chit.name} and record payout`}
                onClick={() => setEditor({ kind: 'close', chit })}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="m9 9 6 6m0-6-6 6" /></svg>
              </button>
            </div>
          </div>
          <p className="chit-completed">{completed}/{rows.filter((row) => row.amount_paise > 0).length} installments</p>
        </section>
      })}
    </>}
    {editor && <LoanDialog title={editor.kind === 'close' ? 'Close chit' : editor.chit ? 'Edit chit' : 'Add chit'}
      busy={busy} onCancel={() => setEditor(null)}>
      {editor.kind === 'close' && editor.chit
        ? <CloseChitForm chit={editor.chit} busy={busy} onClose={close} />
        : <ChitForm chit={editor.chit} busy={busy} onSave={save} />}
    </LoanDialog>}
  </section>
}
