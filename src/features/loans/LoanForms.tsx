import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import type { Loan, LoanCommitment, LoanInput, LoanPayment } from '../../types/loan'
import { createId } from '../../lib/db'
import { errorMessage } from '../../lib/errors'
import { todayLocal } from '../../lib/ledger'
import { calculateLoan, parseRate, parseWholeRupees, validateLoan } from '../../lib/loans'
import { formatMoney } from '../../lib/money'

export function LoanDialog({ title, children, busy, onCancel }: {
  title: string; children: ReactNode; busy: boolean; onCancel: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} className="editor-dialog loan-dialog" aria-labelledby="loan-dialog-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onCancel() }}>
      <div className="section-heading">
        <h2 id="loan-dialog-title">{title}</h2>
        <button className="text-button" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
      {children}
    </dialog>
  )
}

export function LoanForm({ loan, onSave, onBusy }: {
  loan?: Loan; onSave: (input: LoanInput) => Promise<void>; onBusy: (busy: boolean) => void
}) {
  const [name, setName] = useState(loan?.name ?? '')
  const [platform, setPlatform] = useState(loan?.platform ?? '')
  const [direction, setDirection] = useState<'lent' | 'borrowed'>(loan?.direction ?? 'lent')
  const [principal, setPrincipal] = useState(loan ? String(loan.principal_paise / 100) : '')
  const [rate, setRate] = useState(loan ? String(loan.annual_rate_bps / 100) : '')
  const [date, setDate] = useState(loan?.start_date ?? todayLocal())
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    setError('')
    setSaving(true)
    onBusy(true)
    try {
      await onSave(validateLoan({
        name, platform, direction, principal_paise: parseWholeRupees(principal),
        annual_rate_bps: parseRate(rate), start_date: date,
        payments: loan?.payments ?? [], commitments: loan?.commitments ?? [],
      }))
    } catch (reason) {
      setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`)
    } finally {
      setSaving(false)
      onBusy(false)
    }
  }
  return (
    <form onSubmit={submit} noValidate>
      <fieldset disabled={saving}>
        <label htmlFor="loan-direction">Direction</label>
        <select id="loan-direction" value={direction}
          onChange={(event) => setDirection(event.target.value === 'borrowed' ? 'borrowed' : 'lent')}>
          <option value="lent">I lent money</option><option value="borrowed">I borrowed money</option>
        </select>
        <label htmlFor="loan-name">Person / loan name</label>
        <input id="loan-name" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Friend - January loan" />
        <label htmlFor="loan-group">Platform / group (optional)</label>
        <input id="loan-group" maxLength={100} value={platform} onChange={(event) => setPlatform(event.target.value)} placeholder="Personal" />
        <label htmlFor="loan-principal">Original principal (whole INR)</label>
        <input id="loan-principal" inputMode="numeric" required value={principal} onChange={(event) => setPrincipal(event.target.value)} />
        <label htmlFor="loan-rate">Annual interest rate (%)</label>
        <input id="loan-rate" inputMode="decimal" required value={rate} onChange={(event) => setRate(event.target.value)} placeholder="e.g. 12 (enter 0 for interest-free)" />
        <label htmlFor="loan-date">Original loan date</label>
        <input id="loan-date" type="date" min="1000-01-01" max={todayLocal()} required value={date} onChange={(event) => setDate(event.target.value)} />
        <p className="form-note">Enter the original amount, then record every past repayment. Add an optional final due amount or installments under Commitments.</p>
        {loan && <p className="form-note">Changing terms recalculates the entire repayment history. No existing payment will be silently discarded.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary full-width" type="submit">{saving ? 'Saving...' : loan ? 'Save loan terms' : 'Create loan'}</button>
      </fieldset>
    </form>
  )
}

export function LoanEntryForm({ loan, kind, entry, onSave, onBusy }: {
  loan: Loan; kind: 'payment' | 'commitment'; entry?: LoanPayment | LoanCommitment
  onSave: (input: LoanInput) => Promise<void>; onBusy: (busy: boolean) => void
}) {
  const [date, setDate] = useState(entry?.date ?? todayLocal())
  const [amount, setAmount] = useState(entry ? String(entry.amount_paise / 100) : '')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const field = kind === 'payment' ? 'payments' : 'commitments'
  const [entryId] = useState(() => entry?.id ?? createId())

  let closing: bigint | undefined
  let previewError = ''
  if (date >= loan.start_date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    try {
      const previousPayments = kind === 'commitment' ? loan.payments : loan.payments.filter((item) => item.id !== entry?.id
        && (item.date < date || (item.date === date && (!entry || loan.payments.indexOf(item) < loan.payments.indexOf(entry)))))
      closing = calculateLoan({ ...loan, payments: previousPayments }, date).total
    } catch (reason) {
      previewError = errorMessage(reason)
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    onBusy(true)
    setError('')
    try {
      const record = { id: entryId, date, amount_paise: parseWholeRupees(amount) }
      const entries = entry
        ? loan[field].map((item) => item.id === entry.id ? record : item)
        : [...loan[field], record]
      await onSave(validateLoan({ ...loan, [field]: entries }))
    } catch (reason) {
      setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`)
    } finally {
      setSaving(false)
      onBusy(false)
    }
  }
  return (
    <form onSubmit={submit} noValidate>
      <fieldset disabled={saving}>
        <p>{loan.name} &middot; {kind === 'payment' ? loan.direction === 'lent' ? 'Payment received' : 'Payment made' : 'Agreed repayment, not an actual payment'}</p>
        <label htmlFor="entry-date">{kind === 'payment' ? 'Payment date' : 'Due date'}</label>
        <input id="entry-date" type="date" min={loan.start_date} max={kind === 'payment' ? todayLocal() : '9999-12-31'} required
          value={date} onChange={(event) => setDate(event.target.value)} />
        {closing !== undefined && <div className="closing-preview">
          <p role="status">{kind === 'payment' ? 'Amount to close before this payment: ' : 'Estimated closing amount on due date (no further payments): '}<strong>{formatMoney(closing)}</strong></p>
          {closing > 0n && <button type="button" className="text-button" onClick={() => setAmount(String(closing / 100n))}>Use closing amount</button>}
        </div>}
        {previewError && <p className="error" role="alert">{previewError}</p>}
        <label htmlFor="entry-amount">{kind === 'payment' ? 'Total payment (whole INR)' : 'Agreed total amount (whole INR)'}</label>
        <input id="entry-amount" inputMode="numeric" value={amount} required onChange={(event) => setAmount(event.target.value)} />
        <p className="form-note">{kind === 'payment'
          ? 'Interest is cleared first, then principal. Enter the total; the split is calculated automatically. Future payments belong in Commitments.'
          : 'Add one final commitment or several installments. Dates and totals are your agreed plan, not a promise of returns.'}</p>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary full-width" type="submit">{saving ? 'Saving...' : kind === 'payment' ? 'Save payment' : 'Save commitment'}</button>
      </fieldset>
    </form>
  )
}
