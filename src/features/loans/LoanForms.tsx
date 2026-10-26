import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import type { Loan, LoanCommitment, LoanInput, LoanPayment } from '../../types/loan'
import { createId } from '../../lib/db'
import { errorMessage } from '../../lib/errors'
import { isValidDate, todayLocal } from '../../lib/ledger'
import { calculateLoan, completedLoanMonths, loanAnniversary, parseRate, parseWholeRupees, validateLoan } from '../../lib/loans'
import type { PaymentAllocation } from '../../lib/loans'
import { formatLoanMoney } from '../../lib/money'
import { useOutsideDismiss } from '../../lib/useOutsideDismiss'
import { AmountInput } from '../../components/AmountInput'

export function LoanDialog({ title, children, busy, onCancel }: {
  title: string; children: ReactNode; busy: boolean; onCancel: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useOutsideDismiss(ref, onCancel, busy)
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} className="editor-dialog loan-dialog" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); event.stopPropagation(); if (!busy) onCancel() }}>
      <div className="section-heading">
        <h2 id={titleId}>{title}</h2>
        <button className="text-button" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
      {children}
    </dialog>
  )
}

export function LoanForm({ loan, initialDirection, onSave, onBusy }: {
  loan?: Loan; initialDirection?: 'lent' | 'borrowed'; onSave: (input: LoanInput) => Promise<void>; onBusy: (busy: boolean) => void
}) {
  const [name, setName] = useState(loan?.name ?? '')
  const [direction, setDirection] = useState<'lent' | 'borrowed'>(loan?.direction ?? initialDirection ?? 'lent')
  const [principal, setPrincipal] = useState(loan ? String(loan.principal_paise / 100) : '')
  const [rate, setRate] = useState(loan ? String(loan.annual_rate_bps / 100) : '')
  const [date, setDate] = useState(loan?.start_date ?? todayLocal())
  const [payoffDate, setPayoffDate] = useState('')
  const [pendingTerms, setPendingTerms] = useState<LoanInput | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const interestFreeBorrow = direction === 'borrowed' && (!loan || loan.annual_rate_bps === 0)

  function loanInput(): LoanInput {
    return {
      name, platform: loan?.platform ?? 'Personal', direction, principal_paise: parseWholeRupees(principal),
      annual_rate_bps: interestFreeBorrow ? 0 : parseRate(rate), start_date: date,
      payments: loan?.payments ?? [], commitments: loan?.commitments ?? [],
    }
  }
  function payoffFor(input: LoanInput): number {
    if (!isValidDate(date) || !isValidDate(payoffDate) || payoffDate < date) {
      throw new Error('Choose a valid repayment end date on or after the original loan date.')
    }
    const total = calculateLoan(input, payoffDate).total
    return parseWholeRupees(String(total / 100n))
  }
  let payoffAmount: number | undefined
  let payoffError = ''
  const payoffMonths = isValidDate(date) && isValidDate(payoffDate) && payoffDate >= date
    ? completedLoanMonths(date, payoffDate) : undefined
  const payoffDays = payoffMonths === undefined ? 0 : Math.round(
    (Date.parse(`${payoffDate}T00:00:00Z`) - Date.parse(`${loanAnniversary(date, payoffMonths)}T00:00:00Z`)) / 86400000,
  )
  if (!loan && payoffDate) {
    try {
      payoffAmount = payoffFor(loanInput())
    } catch (reason) {
      payoffError = errorMessage(reason)
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    setError('')
    try {
      const input = loanInput()
      if (!loan && payoffDate) {
        input.commitments = [{ id: createId(), date: payoffDate, amount_paise: payoffFor(input) }]
      }
      const validated = validateLoan(input)
      if (loan) setPendingTerms(validated)
      else await persist(validated)
    } catch (reason) {
      setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`)
    }
  }
  async function persist(input: LoanInput) {
    if (saving) return
    setSaving(true)
    onBusy(true)
    try {
      await onSave(input)
    } catch (reason) {
      setPendingTerms(null)
      setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`)
    } finally {
      setSaving(false)
      onBusy(false)
    }
  }
  return (
    <>
    <form onSubmit={submit} noValidate>
      <fieldset disabled={saving}>
        <label htmlFor="loan-direction">Direction</label>
        <select id="loan-direction" value={direction}
          onChange={(event) => setDirection(event.target.value === 'borrowed' ? 'borrowed' : 'lent')}>
          <option value="lent">Lent</option><option value="borrowed">Borrow</option>
        </select>
        <label htmlFor="loan-name">Person / loan name</label>
        <input id="loan-name" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Friend - January loan" />
        <label htmlFor="loan-principal">Original principal (whole INR)</label>
        <AmountInput id="loan-principal" inputMode="numeric" required value={principal} onChange={(event) => setPrincipal(event.target.value)} />
        {interestFreeBorrow ? <p className="form-note">Borrow is interest-free. Record repayments to track what you still need to return.</p> : <>
        <label htmlFor="loan-rate">Annual interest rate (%)</label>
        <input id="loan-rate" inputMode="decimal" required value={rate} onChange={(event) => setRate(event.target.value)} placeholder="e.g. 12 (enter 0 for interest-free)" />
        </>}
        <label htmlFor="loan-date">Original loan date</label>
        <input id="loan-date" type="date" min="1000-01-01" max={todayLocal()} required value={date} onChange={(event) => setDate(event.target.value)} />
        {!loan && <>
          <label htmlFor="loan-payoff-date">Full repayment end date (optional)</label>
          <input id="loan-payoff-date" type="date" min={isValidDate(date) ? date : '1000-01-01'}
            max="9999-12-31" value={payoffDate} onChange={(event) => setPayoffDate(event.target.value)} />
          {payoffMonths !== undefined && <p className="form-note">
            Duration from loan start: {payoffMonths} mon{payoffDays ? ` ${payoffDays} ${payoffDays === 1 ? 'day' : 'days'}` : ''}
          </p>}
          {payoffAmount !== undefined && <p className="closing-preview" role="status">
            Full repayment commitment: <strong>{formatLoanMoney(payoffAmount)}</strong> on {payoffDate}.
            Includes original principal plus interest through this date, assuming no earlier repayments.
          </p>}
          {payoffError && <p className="error" role="alert">{payoffError}</p>}
          <p className="form-note">Leave blank if no end date is agreed. This saves an agreed full-payoff amount, not an actual payment.
            Later repayments or term edits do not automatically rewrite that agreement.</p>
        </>}
        <p className="form-note">Enter the original amount, then record every past repayment. Open Projections to estimate future interest and total owed.</p>
        {loan && <p className="form-note">Changing terms recalculates the entire repayment history. No existing payment will be silently discarded.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary full-width" type="submit">{saving ? 'Saving...' : loan ? 'Save loan terms' : 'Create loan'}</button>
      </fieldset>
    </form>
    {pendingTerms && <LoanDialog title="Confirm term changes?" busy={saving} onCancel={() => setPendingTerms(null)}>
      <p>Save the edited terms for "{pendingTerms.name}"? All repayment allocations and balances will be recalculated.</p>
      <button className="primary" type="button" disabled={saving} onClick={() => void persist(pendingTerms)}>
        {saving ? 'Saving...' : 'Confirm save'}
      </button>
    </LoanDialog>}
    </>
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
  const [manualSplit, setManualSplit] = useState(() => entry !== undefined && 'interest_override_paise' in entry && entry.interest_override_paise !== undefined)
  const [manualInterest, setManualInterest] = useState(() =>
    entry && 'interest_override_paise' in entry && entry.interest_override_paise !== undefined
      ? String(entry.interest_override_paise / 100) : '')
  const [splitInputError, setSplitInputError] = useState('')
  const [principalDraft, setPrincipalDraft] = useState<string | null>(null)

  function parseInterest(value: string): number {
    return /^0+$/.test(value.trim()) ? 0 : parseWholeRupees(value)
  }

  function updatedInput(): LoanInput {
    const record: LoanPayment = { id: entryId, date, amount_paise: parseWholeRupees(amount) }
    if (kind === 'payment' && manualSplit) record.interest_override_paise = parseInterest(manualInterest)
    const entries = entry
      ? loan[field].map((item) => item.id === entry.id ? record : item)
      : [...loan[field], record]
    return validateLoan({ ...loan, [field]: entries })
  }

  let allocation: PaymentAllocation | undefined
  let allocationError = ''
  if (kind === 'payment' && amount.trim()) {
    try {
      const input = updatedInput()
      allocation = calculateLoan(input, date).allocations.find((item) => item.id === entryId)
    } catch (reason) {
      allocationError = errorMessage(reason)
    }
  }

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
      await onSave(updatedInput())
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
          <p role="status">{kind === 'payment' ? 'Amount to close before this payment: ' : 'Estimated closing amount on due date (no further payments): '}<strong>{formatLoanMoney(closing)}</strong></p>
          {closing > 0n && <button type="button" className="text-button" onClick={() => setAmount(String(closing / 100n))}>Use closing amount</button>}
        </div>}
        {previewError && <p className="error" role="alert">{previewError}</p>}
        <label htmlFor="entry-amount">{kind === 'payment' ? 'Total payment (whole INR)' : 'Agreed total amount (whole INR)'}</label>
        <AmountInput id="entry-amount" inputMode="numeric" value={amount} required onChange={(event) => {
          setAmount(event.target.value); setPrincipalDraft(null); setSplitInputError('')
        }} />
        {allocation && <section className="closing-preview" aria-label="Payment allocation preview" aria-live="polite">
          <strong>This payment will cover</strong>
          <dl className="payment-allocation">
            <div><dt>Interest payment</dt><dd>{formatLoanMoney(allocation.interest_paise)}</dd></div>
            <div><dt>Principal payment</dt><dd>{formatLoanMoney(allocation.principal_paise)}</dd></div>
            <div><dt>Remaining amount to close</dt><dd>{formatLoanMoney(allocation.remaining_paise)}</dd></div>
          </dl>
          <p>Preview for the selected payment date. Nothing is saved yet.</p>
        </section>}
        {allocationError && <p className="error" role="alert">Cannot preview this payment. {allocationError}</p>}
        {kind === 'payment' && <div className="payment-adjustments">
          <label htmlFor="adjusted-total">Adjust total payment (whole INR)</label>
          <AmountInput id="adjusted-total" inputMode="numeric" value={amount} onChange={(event) => {
            setAmount(event.target.value); setPrincipalDraft(null); setSplitInputError('')
          }} />
          <label className="manual-split-toggle">
            <input type="checkbox" checked={manualSplit} onChange={(event) => {
              setManualSplit(event.target.checked)
              setSplitInputError('')
              setPrincipalDraft(null)
              if (event.target.checked) setManualInterest(allocation ? String(allocation.interest_paise / 100n) : '0')
            }} />
            Adjust interest / principal split
          </label>
          {manualSplit && <>
            <label htmlFor="adjusted-interest">Interest portion (whole INR)</label>
            <AmountInput id="adjusted-interest" inputMode="numeric" value={manualInterest} onChange={(event) => {
              setManualInterest(event.target.value)
              setPrincipalDraft(null)
              setSplitInputError('')
            }} />
            <label htmlFor="adjusted-principal">Principal portion (whole INR)</label>
            <AmountInput id="adjusted-principal" inputMode="numeric"
              value={principalDraft ?? (() => {
                try {
                  const principal = parseWholeRupees(amount) - parseInterest(manualInterest)
                  return principal >= 0 ? String(principal / 100) : ''
                } catch {
                  return ''
                }
              })()}
              onChange={(event) => {
                setPrincipalDraft(event.target.value)
                try {
                  const principal = parseInterest(event.target.value)
                  const total = parseWholeRupees(amount)
                  if (principal > total) throw new Error('Principal cannot exceed the total payment.')
                  setManualInterest(String((total - principal) / 100))
                  setSplitInputError('')
                } catch (reason) {
                  setSplitInputError(errorMessage(reason))
                }
              }} />
            <p className="form-note">The two portions always add up to the total. Unpaid interest stays pending without compounding.
              Adjusted principal changes future interest. Portions cannot exceed accrued interest or outstanding principal.</p>
            {splitInputError && <p className="error" role="alert">{splitInputError}</p>}
          </>}
        </div>}
        <p className="form-note">{kind === 'payment'
          ? 'Interest is cleared first by default. Enter the total for an automatic split, or adjust the portions above. Future payments belong in Commitments.'
          : 'Add one final commitment or several installments. Dates and totals are your agreed plan, not a promise of returns.'}</p>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary full-width" type="submit" disabled={!!splitInputError}>{saving ? 'Saving...' : kind === 'payment' ? 'Save payment' : 'Save commitment'}</button>
      </fieldset>
    </form>
  )
}
