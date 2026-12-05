import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { HomeLoan, HomeLoanInput, HomeLoanPartPayment, HomeLoanReset } from '../../types/homeLoan'
import { createId, homeLoanRepository, personalLoanRepository } from '../../lib/db'
import { calculateHomeLoan } from '../../lib/homeLoan'
import { errorMessage } from '../../lib/errors'
import { useSyncRefresh } from '../../lib/useSyncRefresh'
import { formatDate, todayLocal } from '../../lib/ledger'
import { loanAnniversary, parseRate } from '../../lib/loans'
import { amountForInput, formatCompactRupees, formatLoanMoney, formatMoney, parseAmount } from '../../lib/money'
import { AmountInput } from '../../components/AmountInput'
import { LoanDialog } from '../loans/LoanForms'
import '../loans/loans.css'
import '../equity/equity.css'
import './homeLoan.css'

type Editor =
  | { kind: 'terms' }
  | { kind: 'part'; entry?: HomeLoanPartPayment }
  | { kind: 'reset'; entry?: HomeLoanReset }
  | { kind: 'remove'; field?: 'part_payments' | 'resets'; id?: string }

function HomeLoanForm({ loan, editor, busy, error, onSave, onError, loanLabel }: {
  loan: HomeLoan | null; editor: Exclude<Editor, { kind: 'remove' }>; busy: boolean; error: string
  loanLabel: string
  onSave: (input: HomeLoanInput) => Promise<void>; onError: (message: string) => void
}) {
  const entry = editor.kind === 'terms' ? undefined : editor.entry
  const [name, setName] = useState(loan?.name ?? '')
  const [balance, setBalance] = useState(loan ? amountForInput(loan.outstanding_paise) : '')
  const [balanceDate, setBalanceDate] = useState(loan?.balance_date ?? todayLocal())
  const [firstEMI, setFirstEMI] = useState(loan?.first_emi_date ?? loanAnniversary(todayLocal(), 1))
  const [emi, setEMI] = useState(loan ? amountForInput(loan.emi_paise) : '')
  const [rate, setRate] = useState(String(
    editor.kind === 'reset' ? (editor.entry?.annual_rate_bps ?? (loan ? calculateHomeLoan(loan).current_rate_bps : 0)) / 100
      : (loan?.annual_rate_bps ?? 0) / 100,
  ))
  const [date, setDate] = useState(entry?.date ?? todayLocal())
  const [amount, setAmount] = useState(editor.kind === 'part' && editor.entry ? amountForInput(editor.entry.amount_paise) : '')
  const [revisedEMI, setRevisedEMI] = useState(editor.kind === 'reset' && editor.entry?.emi_paise
    ? amountForInput(editor.entry.emi_paise) : '')
  const [confirmed, setConfirmed] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    onError('')
    try {
      if (!confirmed) throw new Error('Confirm the automatic EMI expense assumption before saving.')
      let input: HomeLoanInput
      if (editor.kind === 'terms') {
        input = {
          name, outstanding_paise: parseAmount(balance), balance_date: balanceDate,
          annual_rate_bps: parseRate(rate), emi_paise: parseAmount(emi), first_emi_date: firstEMI,
          part_payments: loan?.part_payments ?? [], resets: loan?.resets ?? [],
        }
      } else {
        if (!loan) throw new Error('Set up the loan before recording changes.')
        const id = entry?.id ?? createId()
        input = editor.kind === 'part' ? {
          ...loan,
          part_payments: [...loan.part_payments.filter((payment) => payment.id !== id), {
            id, date, amount_paise: parseAmount(amount),
          }],
        } : {
          ...loan,
          resets: [...loan.resets.filter((reset) => reset.id !== id), {
            id, date, annual_rate_bps: parseRate(rate),
            emi_paise: revisedEMI.trim() ? parseAmount(revisedEMI) : undefined,
          }],
        }
      }
      await onSave(input)
    } catch (reason) {
      onError(`Not saved. ${errorMessage(reason)} Your entries are still here.`)
    }
  }

  return <form onSubmit={(event) => void submit(event)} noValidate className="equity-form">
    <fieldset disabled={busy}>
      {editor.kind === 'terms' ? <>
        <label htmlFor="home-name">Lender / loan name</label>
        <input id="home-name" value={name} maxLength={100} onChange={(event) => setName(event.target.value)} placeholder="e.g. Bank nickname" />
        <label htmlFor="home-balance">Outstanding principal (INR)</label>
        <AmountInput id="home-balance" inputMode="decimal" value={balance} onChange={(event) => setBalance(event.target.value)} />
        <label htmlFor="home-balance-date">Balance as of</label>
        <input id="home-balance-date" type="date" min="1000-01-01" max={todayLocal()} value={balanceDate} onChange={(event) => setBalanceDate(event.target.value)} />
        <label htmlFor="home-rate">Annual interest rate (%)</label>
        <input id="home-rate" inputMode="decimal" value={rate} onChange={(event) => setRate(event.target.value)} />
        <label htmlFor="home-emi">Monthly EMI (INR)</label>
        <AmountInput id="home-emi" inputMode="decimal" value={emi} onChange={(event) => setEMI(event.target.value)} />
        <label htmlFor="home-first-emi">First EMI after this balance date</label>
        <input id="home-first-emi" type="date" min="1000-01-01" max="9999-12-31" value={firstEMI} onChange={(event) => setFirstEMI(event.target.value)} />
        <p className="form-note">Use the principal outstanding immediately after the last included EMI. No expenses before this balance date are created.
          Editing the starting balance or terms recalculates all tracked history. Use a rate reset for later interest-rate changes.</p>
      </> : <>
        <label htmlFor="home-event-date">{editor.kind === 'part' ? 'Part payment date' : 'Rate effective date'}</label>
        <input id="home-event-date" type="date" min="1000-01-01" max={editor.kind === 'part' ? todayLocal() : '9999-12-31'}
          value={date} onChange={(event) => setDate(event.target.value)} />
        {editor.kind === 'part' ? <>
          <label htmlFor="home-part-amount">Part payment amount (INR)</label>
          <AmountInput id="home-part-amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
          <p className="form-note">Recorded as an actual expense and applied directly to principal. EMI stays unchanged; the remaining tenure is recalculated.</p>
        </> : <>
          <label htmlFor="home-reset-rate">New annual interest rate (%)</label>
          <input id="home-reset-rate" inputMode="decimal" value={rate} onChange={(event) => setRate(event.target.value)} />
          <label htmlFor="home-reset-emi">Revised monthly EMI (INR, optional)</label>
          <AmountInput id="home-reset-emi" inputMode="decimal" value={revisedEMI} onChange={(event) => setRevisedEMI(event.target.value)} placeholder="Keep EMI unchanged" />
          <p className="form-note">Leave EMI blank to keep the existing EMI and recalculate tenure.
            The rate effective on an EMI date applies to that full monthly interest charge; no daily proration is modeled.</p>
        </>}
      </>}
      <label className="home-consent">
        <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
        I understand past scheduled EMIs are assumed paid and automatically posted as expenses.
        Changes recalculate those linked expenses; future EMIs remain projections.
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary full-width" type="submit">{busy ? 'Saving...' : editor.kind === 'terms'
        ? `Save ${loanLabel}` : editor.kind === 'part' ? 'Save part payment' : 'Save rate reset'}</button>
    </fieldset>
  </form>
}

function formatScheduleMoney(amountPaise: number, kind: HomeLoan['id']) {
  return kind === 'personal' ? formatLoanMoney(amountPaise) : formatMoney(amountPaise)
}

export function HomeLoanWorkspace({ onTransactionsChanged, initialKind = 'primary' }: {
  onTransactionsChanged: () => void
  initialKind?: 'primary' | 'personal'
}) {
  const [kind, setKind] = useState<'primary' | 'personal'>(initialKind)
  return <section aria-label="Loans">
    <div className="welcome loans-page-heading">
      <div><h1 id="home-loan-title">Loans</h1><p className="home-loan-caption">EMIs, part payments, rate resets, and the path to being debt-free.</p></div>
      <div className="home-actions loan-type-actions" role="group" aria-label="Loan type">
        <button className="secondary" aria-label="Home loan" title="Home loan" aria-pressed={kind === 'primary'} onClick={() => setKind('primary')}>HL</button>
        <button className="secondary" aria-label="Personal loan" title="Personal loan" aria-pressed={kind === 'personal'} onClick={() => setKind('personal')}>PL</button>
      </div>
    </div>
    <LoanWorkspace key={kind} kind={kind} onTransactionsChanged={onTransactionsChanged} />
  </section>
}

function LoanWorkspace({ kind, onTransactionsChanged }: {
  kind: HomeLoan['id']; onTransactionsChanged: () => void
}) {
  const repository = kind === 'personal' ? personalLoanRepository : homeLoanRepository
  const loanLabel = kind === 'personal' ? 'personal loan' : 'home loan'
  const title = kind === 'personal' ? 'Personal loan' : 'Home Loan'
  const [loan, setLoan] = useState<HomeLoan | null>(null)
  const [loading, setLoading] = useState(true)
  const [storageError, setStorageError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<Editor | null>(null)
  const today = todayLocal()
  const load = useCallback(() => repository.get().then((saved) => {
    if (saved) calculateHomeLoan(saved)
    setLoan(saved)
    onTransactionsChanged()
  }).catch((reason: unknown) => {
    setStorageError(`Could not load ${title}. ${errorMessage(reason)} Saved records have not been cleared.`)
  }).finally(() => setLoading(false)), [onTransactionsChanged, repository, title])
  useEffect(() => { void load() }, [load])
  const refreshAfterSync = useCallback(() => { void load() }, [load])
  useSyncRefresh(refreshAfterSync)

  function reload() {
    setNotice('')
    setError('')
    setLoading(true)
    setStorageError('')
    void load()
  }
  function open(next: Editor) {
    setError('')
    setNotice('')
    setEditor(next)
  }
  async function save(input: HomeLoanInput) {
    if (busy) return
    setBusy(true)
    try {
      const saved = await repository.save(input, loan ?? undefined)
      setLoan(saved)
      setEditor(null)
      setNotice(`${kind === 'personal' ? 'Personal' : 'Home'} loan saved. Past scheduled EMIs and part payments are linked as expenses.`)
      onTransactionsChanged()
    } finally { setBusy(false) }
  }
  async function remove() {
    if (!loan || editor?.kind !== 'remove' || busy) return
    setBusy(true)
    setError('')
    try {
      if (editor.field === 'part_payments') {
        setLoan(await repository.save({ ...loan, part_payments: loan.part_payments.filter((item) => item.id !== editor.id) }, loan))
      } else if (editor.field === 'resets') {
        setLoan(await repository.save({ ...loan, resets: loan.resets.filter((item) => item.id !== editor.id) }, loan))
      } else {
        await repository.remove(loan)
        setLoan(null)
      }
      setEditor(null)
      setNotice('Loan record removed and linked expenses recalculated.')
      onTransactionsChanged()
    } catch (reason) {
      setError(`Not removed. ${errorMessage(reason)}`)
    } finally { setBusy(false) }
  }

  const plan = loan ? calculateHomeLoan(loan, today) : null
  const finalEmi = loan && plan
    ? [...loan.resets].filter((reset) => reset.date <= plan.payoff_date && reset.emi_paise !== undefined)
      .sort((a, b) => a.date.localeCompare(b.date)).at(-1)?.emi_paise ?? loan.emi_paise
    : 0
  const finalPaymentMayBeSmaller = !!plan && plan.rows.at(-1)?.kind === 'emi'
    && plan.rows.at(-1)!.amount_paise < finalEmi
  const graphPoints = loan && plan ? [
    { date: loan.balance_date, balance_paise: loan.outstanding_paise },
    ...plan.rows,
  ] : []
  const startTime = loan ? Date.parse(loan.balance_date) : 0
  const duration = Math.max(1, Date.parse(plan?.payoff_date ?? today) - startTime)
  const xFor = (date: string) => 35 + (Date.parse(date) - startTime) / duration * 530
  const graphPath = loan ? graphPoints.map((point, index) =>
    `${index ? 'L' : 'M'}${xFor(point.date)},${175 - point.balance_paise / loan.outstanding_paise * 145}`).join(' ') : ''

  return <section className="equity-workspace home-workspace" aria-labelledby="home-loan-title">
    {notice && <p className="notice" role="status">{notice}</p>}
    {loading ? <p role="status">Opening {loanLabel}...</p> : storageError ? <p className="error" role="alert">
      {storageError} <button className="text-button" onClick={reload}>Retry {loanLabel}</button>
    </p> : !loan || !plan ? <section className="card equity-panel">
      <h2>Start with your current outstanding balance</h2>
      <p>No old repayment history is required. Track one {loanLabel} from a dated principal balance.</p>
      <button className="primary" onClick={() => open({ kind: 'terms' })}>Add {loanLabel}</button>
    </section> : <>
      <section className="card equity-panel">
        <div className="equity-section-heading loan-title-actions"><h2 id="loan-record-title">{loan.name}</h2>
          <div className="loan-title-action-buttons">
            <button className="text-button loan-icon-button" aria-label={`Edit ${loanLabel}`} title={`Edit ${loanLabel}`}
              onClick={() => open({ kind: 'terms' })}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" /></svg>
            </button>
            <button className="text-button danger loan-icon-button" aria-label={`Delete this ${loanLabel}`} title={`Delete ${loanLabel}`}
              onClick={() => open({ kind: 'remove' })}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18m-2 0-.9 14H5.9L5 6m4 0V4h6v2m-5 4v7m4-7v7" /></svg>
            </button>
          </div>
        </div>
        <div className="home-actions">
          <button className="primary" onClick={() => open({ kind: 'part' })}>Record part payment</button>
          <button className="secondary" onClick={() => open({ kind: 'reset' })}>Update interest rate</button>
        </div>
        <section className="summary-grid equity-summary-grid" aria-label={`${kind === 'personal' ? 'Personal' : 'Home'} loan summary`}>
          <article className="summary-card"><p>Outstanding principal</p><strong>{kind === 'personal'
            ? formatLoanMoney(plan.outstanding_paise) : formatCompactRupees(plan.outstanding_paise)}</strong>
            <span>Estimated as of {formatDate(today)}</span></article>
          <article className="summary-card"><p>Monthly EMI</p><strong>{kind === 'personal'
            ? formatLoanMoney(plan.current_emi_paise) : formatCompactRupees(plan.current_emi_paise)}</strong>
            <span>Current rate: {plan.current_rate_bps / 100}% p.a.</span></article>
          <article className="summary-card"><p>Estimated payoff</p><strong>{formatDate(plan.payoff_date)}</strong>
            <span>{plan.remaining_emis} EMIs remaining{finalPaymentMayBeSmaller ? '; final payment may be smaller' : ''}</span></article>
          <article className="summary-card"><p>Remaining interest</p><strong>{formatCompactRupees(plan.future_interest_paise)}</strong><span>Tracked paid outflow: {formatCompactRupees(plan.paid_paise)}</span></article>
        </section>
        <p className="form-note">Past scheduled EMIs are assumed paid and posted as expenses, not bank-confirmed payments.
          Do not enter those payments again in Transactions. Reloading posts newly due EMIs; nothing runs while this app is closed.</p>
      </section>
      <section className="card equity-panel">
        <h2>Balance projection until payoff</h2>
        <div className="home-chart">
          <svg viewBox="0 0 600 220" role="img" aria-label={`${kind === 'personal' ? 'Personal' : 'Home'} loan outstanding balance until payoff`}>
            <line x1="35" y1="175" x2="565" y2="175" />
            <text x="35" y="18">{kind === 'personal'
              ? formatLoanMoney(loan.outstanding_paise) : formatCompactRupees(loan.outstanding_paise)}</text>
            <text x="565" y="165" textAnchor="end">{formatCompactRupees(0)}</text>
            <path d={graphPath} />
            {today < plan.payoff_date && <line className="home-today" x1={xFor(today)} y1="25" x2={xFor(today)} y2="175"><title>Today</title></line>}
            <text x="35" y="205">{formatDate(loan.balance_date)}</text>
            <text x="565" y="205" textAnchor="end">{formatDate(plan.payoff_date)}</text>
          </svg>
        </div>
        <p className="form-note">Monthly reducing balance: annual rate / 12, interest rounded to {kind === 'personal' ? 'whole rupees' : 'paise'}.
          {kind === 'personal' && ' Final rounding residue up to ₹1 is settled in the final EMI.'}{' '}
          First EMI includes one full monthly charge. Part payments reduce principal before that month's EMI;
          same-day rate resets apply first. No daily proration, fees, penalties, or bank reconciliation.
          EMI stays unchanged unless a revised EMI is explicitly entered. Estimates may differ from your bank.</p>
        <details><summary>Monthly repayment schedule ({plan.rows.length} entries)</summary>
          <div className="loan-table-scroll" role="region" aria-label={`${kind === 'personal' ? 'Personal' : 'Home'} loan repayment schedule`} tabIndex={0}>
            <table className="loan-table"><thead><tr>
              <th scope="col">Date</th><th scope="col">Type</th><th scope="col">Status</th><th scope="col">Rate</th>
              <th scope="col">Payment</th><th scope="col">Principal</th><th scope="col">Interest</th><th scope="col">Balance</th>
            </tr></thead><tbody>{plan.rows.map((row) => <tr key={row.id}>
              <th scope="row">{formatDate(row.date)}</th><td>{row.kind === 'emi' ? 'EMI' : 'Part payment'}</td>
              <td>{row.kind === 'part' ? 'Recorded' : row.date <= today ? 'Assumed paid' : 'Projected'}</td>
              <td>{row.annual_rate_bps / 100}%</td><td>{formatScheduleMoney(row.amount_paise, kind)}</td>
              <td>{formatScheduleMoney(row.principal_paise, kind)}</td><td>{formatScheduleMoney(row.interest_paise, kind)}</td>
              <td>{formatScheduleMoney(row.balance_paise, kind)}</td>
            </tr>)}</tbody></table>
          </div>
        </details>
      </section>
      <section className="card equity-panel"><h2>Part payments</h2>
        {!loan.part_payments.length ? <p>No part payments recorded.</p> : [...loan.part_payments].sort((a, b) => b.date.localeCompare(a.date)).map((entry) =>
          <div className="equity-history-row" key={entry.id}><div><strong>{formatCompactRupees(entry.amount_paise)}</strong><span>{formatDate(entry.date)}</span></div>
            <div className="equity-actions"><button className="text-button" aria-label={`Edit part payment ${entry.date}`} onClick={() => open({ kind: 'part', entry })}>Edit</button>
              <button className="text-button danger" aria-label={`Delete part payment ${entry.date}`} onClick={() => open({ kind: 'remove', field: 'part_payments', id: entry.id })}>Delete</button></div></div>)}
      </section>
      <section className="card equity-panel"><h2>Interest-rate resets</h2>
        {!loan.resets.length ? <p>No rate resets recorded.</p> : [...loan.resets].sort((a, b) => b.date.localeCompare(a.date)).map((entry) =>
          <div className="equity-history-row" key={entry.id}><div><strong>{entry.annual_rate_bps / 100}% p.a.</strong><span>Effective {formatDate(entry.date)}
            {entry.emi_paise ? `; revised EMI ${formatCompactRupees(entry.emi_paise)}` : '; EMI unchanged'}</span></div>
            <div className="equity-actions"><button className="text-button" aria-label={`Edit rate reset ${entry.date}`} onClick={() => open({ kind: 'reset', entry })}>Edit</button>
              <button className="text-button danger" aria-label={`Delete rate reset ${entry.date}`} onClick={() => open({ kind: 'remove', field: 'resets', id: entry.id })}>Delete</button></div></div>)}
      </section>
      <button className="text-button danger" onClick={() => open({ kind: 'remove' })}>Delete {loanLabel}</button>
    </>}
    {editor && <LoanDialog title={editor.kind === 'terms' ? loan ? `Edit ${loanLabel}` : `Add ${loanLabel}`
      : editor.kind === 'part' ? editor.entry ? 'Edit part payment' : 'Record part payment'
        : editor.kind === 'reset' ? editor.entry ? 'Edit rate reset' : 'Update interest rate'
          : 'Delete loan record?'} busy={busy} onCancel={() => setEditor(null)}
      className={editor.kind === 'remove' ? 'home-delete-dialog' : undefined}>
      {editor.kind === 'remove' ? <>
        <div className="loan-delete-warning" role="note">
          <strong>This action cannot be undone</strong>
          <span>{editor.field ? 'This entry will be deleted and the payoff schedule and linked loan expenses recalculated.'
            : `This ${loanLabel}, all its changes, and its linked expense entries will be permanently deleted. Other expenses are kept.`}</span>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="delete-button" disabled={busy} onClick={() => void remove()}>{busy ? 'Removing...' : 'Delete permanently'}</button>
      </> : <HomeLoanForm loan={loan} editor={editor} busy={busy} error={error} onSave={save} onError={setError} loanLabel={loanLabel} />}
    </LoanDialog>}
  </section>
}
