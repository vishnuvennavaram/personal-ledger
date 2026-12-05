import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { Chit, ChitInput } from '../../types/chit'
import { chitRepository } from '../../lib/db'
import { chitEndDate, chitMonths, chitNetPayout, chitPayoutForecast, chitSchedule, isChitMonthPaid, parseChitAmount, parseChitAmounts } from '../../lib/chits'
import { errorMessage } from '../../lib/errors'
import { useSyncRefresh } from '../../lib/useSyncRefresh'
import { formatDate, todayLocal } from '../../lib/ledger'
import { amountForInput, formatLoanMoney, parseAmount } from '../../lib/money'
import { AmountInput } from '../../components/AmountInput'
import { RecordTile } from '../../components/RecordTile'
import { LoanDialog } from '../loans/LoanForms'
import '../loans/loans.css'
import '../equity/equity.css'
import './chits.css'

type Editor =
  | { kind: 'edit'; chit?: Chit }
  | { kind: 'pay'; chit: Chit; month: string }
  | { kind: 'close'; chit: Chit }

function formatChitMonth(month: string) {
  return new Intl.DateTimeFormat('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' })
    .format(new Date(`${month}-01T00:00:00Z`)).replace(/\s+/g, '-')
}

function PayoutDueIcon({ month }: { month: string }) {
  const label = `Projected payout due ${formatChitMonth(month)}`
  return <span className="chit-payout-due-icon" role="img" aria-label={label} title={label}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3 9h18m-9 1v6m-2-2 2 2 2-2" /></svg>
  </span>
}

function ChitForm({ chit, busy, onSave }: {
  chit?: Chit; busy: boolean; onSave: (input: ChitInput) => Promise<void>
}) {
  const [name, setName] = useState(chit?.name ?? '')
  const [expectedPayout, setExpectedPayout] = useState(chit?.expected_payout_paise === undefined
    ? '' : amountForInput(chit.expected_payout_paise))
  const [expectedCharges, setExpectedCharges] = useState(chit?.expected_charges_paise === undefined
    ? '' : amountForInput(chit.expected_charges_paise))
  const [rows, setRows] = useState(chit ? chitSchedule(chit).map((entry) => ({
    month: entry.month, amount: amountForInput(entry.amount_paise),
  })) : [])
  const [count, setCount] = useState(chit ? String(chitSchedule(chit).length) : '')
  const [importText, setImportText] = useState('')
  const start = rows[0]?.month ?? ''
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const currentMonth = todayLocal().slice(0, 7)
  const monthChoiceValues = new Set<string>()
  const choiceBase = start || currentMonth
  for (let offset = 0; offset <= 240; offset++) {
    const [year, month] = choiceBase.split('-').map(Number)
    const index = year * 12 + month - 1 - 120 + offset
    monthChoiceValues.add(`${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`)
  }
  if (start && !monthChoiceValues.has(start)) monthChoiceValues.add(start)
  const monthChoices = [...monthChoiceValues].sort()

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
      const amounts = parseChitAmounts(importText, Number(count))
      setRows((current) => current.map((row, index) => ({ ...row, amount: amounts[index] ?? '' })))
    } catch (reason) { setError(`Not imported. ${errorMessage(reason)} The existing table is unchanged.`) }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    try {
      if (!confirmed) throw new Error('Confirm that only explicitly paid chit installments are recorded as investments.')
      const months = chitMonths(start, Number(count))
      if (rows.length !== months.length || rows.some((row, index) => row.month !== months[index])) {
        throw new Error('Generate the matching number of consecutive installment rows before saving.')
      }
      const installments = rows.map((row, index) => {
        try { return { month: row.month, amount_paise: parseChitAmount(row.amount) } }
        catch (reason) { throw new Error(`EMI ${index + 1}: ${errorMessage(reason)}`) }
      })
      const previousRows = chit ? chitSchedule(chit) : []
      if (chit?.payment_tracking === 'explicit'
        && installments.some((entry, index) => previousRows[index]
          && isChitMonthPaid(chit, previousRows[index].month) && entry.amount_paise <= 0)) {
        throw new Error('A confirmed payment must keep a positive installment amount.')
      }
      const firstPayment = installments.find((entry) => entry.amount_paise > 0)
      if (!firstPayment) throw new Error('Enter at least one positive EMI amount for the chit.')
      await onSave({
        name, start_month: start, end_month: months.at(-1)!,
        monthly_amount_paise: firstPayment.amount_paise,
        overrides: installments,
        payouts: chit?.payouts ?? [],
        expected_payout_paise: expectedPayout.trim() ? parseAmount(expectedPayout) : undefined,
        expected_charges_paise: expectedCharges.trim() ? parseChitAmount(expectedCharges) : undefined,
      })
    } catch (reason) {
      setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`)
    }
  }

  return <form className="equity-form" noValidate onSubmit={(event) => void submit(event)}>
    <fieldset disabled={busy}>
      <label htmlFor="chit-name">Chit name</label>
      <input id="chit-name" value={name} maxLength={100} onChange={(event) => setName(event.target.value)} />
      <label htmlFor="chit-expected-payout">Full chit amount (INR)</label>
      <AmountInput id="chit-expected-payout" value={expectedPayout} placeholder="Enter when known"
        onChange={(event) => setExpectedPayout(event.target.value)} />
      <label htmlFor="chit-expected-charges">Deduction by chit manager (INR)</label>
      <AmountInput id="chit-expected-charges" inputMode="decimal" value={expectedCharges} placeholder="Enter when known"
        onChange={(event) => setExpectedCharges(event.target.value)} />
      <label htmlFor="chit-month-count">Number of months</label>
      <input id="chit-month-count" type="number" min="1" max="1200" step="1" value={count} onChange={(event) => resize(event.target.value)} />
      {!!rows.length && <>
        <label htmlFor="chit-start-month">Start month</label>
        <select id="chit-start-month" value={start} onChange={(event) => changeStart(event.target.value)}>
          {monthChoices.map((month) => <option key={month} value={month}>{formatChitMonth(month)}</option>)}
        </select>
        <div className="loan-table-scroll" role="region" aria-label="Chit installment inputs" tabIndex={0}>
          <table className="loan-table chit-input-table">
            <thead><tr><th scope="col">No.</th><th scope="col">Month</th><th scope="col">EMI (INR)</th></tr></thead>
            <tbody>{rows.map((row, index) => <tr key={index}>
              <th scope="row">{index + 1}</th>
              <td className="chit-input-month">{formatChitMonth(row.month)}</td>
              <td><AmountInput aria-label={`EMI ${index + 1} (INR)`} placeholder={`EMI ${index + 1}`} inputMode="decimal" value={row.amount}
                onChange={(event) => setRows((current) => current.map((entry, position) => position === index ? { ...entry, amount: event.target.value } : entry))} /></td>
            </tr>)}</tbody>
          </table>
        </div>
        <p className="loan-muted">Set the first month in row 1; later months fill automatically. Enter every EMI, or zero for no payment.</p>
        <details><summary>Paste rows extracted in chat</summary>
          <label htmlFor="chit-import">Extracted installment rows</label>
          <textarea id="chit-import" rows={5} value={importText} onChange={(event) => setImportText(event.target.value)}
            placeholder={'1000\n2000\n3000\n...'} />
          <p className="loan-muted">One amount in rupees per line. Values fill installments from row 1 down; you can paste fewer amounts than months. Import replaces all amounts after validation; review before saving.</p>
          <button className="secondary" type="button" onClick={importRows}>Fill table from pasted rows</button>
        </details>
      </>}
      <label className="chit-consent"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
        I understand only installments confirmed with Pay are recorded as investments. Editing the table recalculates linked payments.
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
      <AmountInput id="chit-close-amount" value={amount} onChange={(event) => setAmount(event.target.value)} />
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

function ChitPaymentForm({ chit, month, busy, onPay }: {
  chit: Chit; month: string; busy: boolean; onPay: (month: string, amount: number) => Promise<void>
}) {
  const scheduledAmount = chitSchedule(chit).find((row) => row.month === month)?.amount_paise ?? 0
  const [amount, setAmount] = useState(amountForInput(scheduledAmount))
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    try {
      const amountPaise = parseChitAmount(amount)
      if (amountPaise <= 0) throw new Error('Enter a positive amount for the payment.')
      await onPay(month, amountPaise)
    } catch (reason) {
      setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`)
    }
  }

  return <form noValidate onSubmit={(event) => void submit(event)}>
    <fieldset disabled={busy}>
      <p>Confirm payment for <strong>{chit.name}</strong> — {formatChitMonth(month)}. The month is locked to the next unpaid installment.</p>
      <label htmlFor="chit-payment-amount">Installment amount (INR)</label>
      <AmountInput id="chit-payment-amount" inputMode="decimal" value={amount}
        onChange={(event) => setAmount(event.target.value)} />
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary full-width" type="submit">{busy ? 'Recording...' : 'Confirm and record payment'}</button>
    </fieldset>
  </form>
}

export function ChitWorkspace({ onTransactionsChanged }: { onTransactionsChanged: () => void }) {
  const [chits, setChits] = useState<Chit[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [management, setManagement] = useState<'edit' | 'delete' | null>(null)
  const [managementId, setManagementId] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const calendarMonth = todayLocal().slice(0, 7)
  const payoutForecast = chitPayoutForecast(chits)
  const upcomingProjectedPayoutMonths = new Set(payoutForecast
    .filter((group) => group.entries.some((chit) => chit.expected_payout_paise !== undefined))
    .map((group) => group.month))
  const expectedPayoutTotal = chits.reduce((sum, chit) =>
    sum + BigInt(chit.expected_payout_paise ?? 0), 0n)
  const chitsWithExpectedPayout = chits.filter((chit) => chit.expected_payout_paise !== undefined).length
  const selected = chits.find((chit) => chit.id === selectedId)
  const load = useCallback(() => chitRepository.list().then((records) => {
    setChits(records)
    onTransactionsChanged()
  }).catch((reason: unknown) => {
    setLoadError(`Could not load Chits. ${errorMessage(reason)} Saved records have not been cleared.`)
  }).finally(() => setLoading(false)), [onTransactionsChanged])
  useEffect(() => { void load() }, [load])
  const refreshAfterSync = useCallback(() => { void load() }, [load])
  useSyncRefresh(refreshAfterSync)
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
      setNotice('Chit saved. Only confirmed payments are recorded as investments.')
      onTransactionsChanged()
    } finally { setBusy(false) }
  }
  async function pay(month: string, amount: number) {
    const chit = editor?.kind === 'pay' ? editor.chit : undefined
    if (busy || !chit) return
    setBusy(true)
    try {
      const saved = await chitRepository.pay(chit, month, amount)
      setChits((current) => [...current.filter((entry) => entry.id !== saved.id), saved])
      setEditor(null)
      setNotice(`Payment for ${formatChitMonth(month)} recorded as a Chit fund investment.`)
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
        <h1 id="chits-title">Chit Funds</h1>
      </div>
    </div></div>
    {notice && <p className="notice" role="status">{notice}</p>}
    {loading ? <p role="status">Opening chits...</p> : loadError ? <p className="error" role="alert">
      {loadError} <button className="text-button" onClick={reload}>Retry loading</button>
    </p> : <>
      {!selected && <section className="chit-total-section" aria-label="Total chits">
        <div className="chit-section-actions" role="group" aria-label="Chit management actions">
          <button className="primary" onClick={() => { setNotice(''); setEditor({ kind: 'edit' }) }}>Add</button>
          <button className="secondary" disabled={!chits.length}
            onClick={() => { setManagementId(''); setManagement('edit') }}>Edit</button>
          <button className="secondary record-delete-trigger" disabled={!chits.length}
            onClick={() => { setManagementId(''); setManagement('delete') }}>Delete</button>
        </div>
        {!chits.length && <p className="chit-empty-state">No chits yet. Add a chit name and number of months, then fill its EMI table.</p>}
        <RecordTile className="chit-record-tile chit-total-card" title="Total chits"
          amountLabel="Full chit amount" amount={formatLoanMoney(expectedPayoutTotal)} metadata={null}
          details={chitsWithExpectedPayout < chits.length && <p className="chit-total-note">
            Expected payout entered for {chitsWithExpectedPayout} of {chits.length} chits.
          </p>} />
      </section>}
      {!selected && <div className="chit-tile-list">{chits.map((chit) => {
        const rows = chitSchedule(chit)
        const completed = rows.filter((row) => isChitMonthPaid(chit, row.month)).length
        const nextInstallment = rows.find((row) => !isChitMonthPaid(chit, row.month))
        const payoutNear = upcomingProjectedPayoutMonths.has(chit.end_month) && chit.expected_payout_paise !== undefined
        const showPayoutIcon = payoutNear && completed >= rows.length - 1
        return <RecordTile key={chit.id} className="chit-record-tile" title={chit.name}
          onSelect={() => setSelectedId(chit.id)}
          amountLabel={nextInstallment ? `Next pay · ${formatChitMonth(nextInstallment.month)}` : 'Next pay'}
          amount={formatLoanMoney(nextInstallment?.amount_paise ?? 0)}
          actions={<button className="primary record-pay-button" aria-label={`${nextInstallment ? 'Pay' : 'Close'} ${chit.name}`}
            disabled={!!nextInstallment && nextInstallment.month > calendarMonth}
            onClick={() => {
              if (!nextInstallment) setEditor({ kind: 'close', chit })
              else if (nextInstallment.month <= calendarMonth) setEditor({ kind: 'pay', chit, month: nextInstallment.month })
            }}>{nextInstallment ? 'Pay' : 'Close'}</button>}
          metadata={<>
            <div className="record-tile-metadata-item"><span>Total amount:</span><strong>
              {chit.expected_payout_paise === undefined ? 'Not entered' : formatLoanMoney(chit.expected_payout_paise)}
            </strong></div>
            <div className="record-tile-metadata-item"><span>Total months:</span><strong>{rows.length}</strong></div>
          </>}
          details={<div className="record-tile-detail chit-completion-detail"><span>Months completed / total</span>
            <strong>{completed} / {rows.length}</strong>
            {showPayoutIcon && <PayoutDueIcon month={chit.end_month} />}
          </div>}
        />
      })}</div>}
      {selected && (() => {
        const rows = chitSchedule(selected)
        const completed = rows.filter((row) => isChitMonthPaid(selected, row.month)).length
        const nextInstallment = rows.find((row) => !isChitMonthPaid(selected, row.month))
        const payoutNear = upcomingProjectedPayoutMonths.has(selected.end_month) && selected.expected_payout_paise !== undefined
        const showPayoutIcon = payoutNear && completed >= rows.length - 1
        return <section className="chit-detail" aria-label={selected.name}>
          <RecordTile className="chit-record-tile chit-detail-summary" title={selected.name}
            leadingAction={<button className="secondary loan-back-button" aria-label="Back to all chits" onClick={() => setSelectedId('')}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6M9 12h12" /></svg>
            </button>}
            amountLabel={nextInstallment ? `Next pay · ${formatChitMonth(nextInstallment.month)}` : 'Next pay'}
            amount={formatLoanMoney(nextInstallment?.amount_paise ?? 0)}
            actions={<button className="primary record-pay-button" aria-label={`${nextInstallment ? 'Pay' : 'Close'} ${selected.name}`}
              disabled={!!nextInstallment && nextInstallment.month > calendarMonth}
              onClick={() => {
                if (!nextInstallment) setEditor({ kind: 'close', chit: selected })
                else if (nextInstallment.month <= calendarMonth) setEditor({ kind: 'pay', chit: selected, month: nextInstallment.month })
              }}>{nextInstallment ? 'Pay' : 'Close'}</button>}
            metadata={<>
              <div className="record-tile-metadata-item"><span>Total amount:</span><strong>
                {selected.expected_payout_paise === undefined ? 'Not entered' : formatLoanMoney(selected.expected_payout_paise)}
              </strong></div>
              <div className="record-tile-metadata-item"><span>Total months:</span><strong>{rows.length}</strong></div>
            </>}
            details={<div className="record-tile-detail chit-completion-detail"><span>Months completed / total</span>
              <strong>{completed} / {rows.length}</strong>
              {showPayoutIcon && <PayoutDueIcon month={selected.end_month} />}
            </div>}
          />
          <section className="card equity-panel chit-monthly-payments" aria-label="Monthly chit payments">
            <h2>Monthly payments</h2>
            <div className="loan-table-scroll" role="region" aria-label={`${selected.name} monthly payments`} tabIndex={0}>
              <table className="loan-table">
                <thead><tr><th scope="col">Month</th><th scope="col">Amount</th></tr></thead>
                <tbody>{rows.map((row) => <tr key={row.month} className={row.month === calendarMonth ? 'chit-current-month' : undefined}
                  aria-current={row.month === calendarMonth ? 'date' : undefined}>
                  <th scope="row">{new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
                    .format(new Date(`${row.month}-01T00:00:00Z`))}</th>
                  <td>{formatLoanMoney(row.amount_paise)}</td>
                </tr>)}</tbody>
              </table>
            </div>
          </section>
        </section>
      })()}
    </>}
    {editor && <LoanDialog title={editor.kind === 'close' ? 'Close chit' : editor.kind === 'pay'
      ? 'Record chit payment' : editor.chit ? 'Edit chit' : 'Add chit'}
      busy={busy} onCancel={() => setEditor(null)}>
      {editor.kind === 'close' && editor.chit
        ? <CloseChitForm chit={editor.chit} busy={busy} onClose={close} />
        : editor.kind === 'pay' ? <ChitPaymentForm chit={editor.chit} month={editor.month} busy={busy} onPay={pay} />
          : <ChitForm chit={editor.chit} busy={busy} onSave={save} />}
    </LoanDialog>}
    {management && <LoanDialog title={management === 'edit' ? 'Edit chit' : 'Delete chit'}
      busy={busy} onCancel={() => setManagement(null)} className="record-select-dialog">
      <label htmlFor="manage-chit">Choose chit</label>
      <select id="manage-chit" className="record-select-item" value={managementId} onChange={(event) => setManagementId(event.target.value)}>
        <option value="">Select a chit</option>
        {chits.map((chit) => <option key={chit.id} value={chit.id}>{chit.name}</option>)}
      </select>
      <button className={management === 'delete' ? 'delete-button full-width' : 'primary full-width'}
        disabled={!managementId} onClick={() => {
          const chit = chits.find((entry) => entry.id === managementId)
          if (!chit) return
          setManagement(null)
          setNotice('')
          setEditor(management === 'edit' ? { kind: 'edit', chit } : { kind: 'close', chit })
        }}>{management === 'edit' ? 'Edit selected chit' : 'Continue to payout and close'}</button>
    </LoanDialog>}
  </section>
}
