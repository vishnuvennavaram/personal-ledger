import { useCallback, useEffect, useState } from 'react'
import type { Loan, LoanInput } from '../../types/loan'
import { loanRepository } from '../../lib/db'
import { errorMessage } from '../../lib/errors'
import { formatDate, isValidDate, todayLocal } from '../../lib/ledger'
import { calculateLoan, commitmentStatus } from '../../lib/loans'
import { formatMoney } from '../../lib/money'
import { LoanDialog, LoanEntryForm, LoanForm } from './LoanForms'
import { LoanCashFlow } from './LoanCashFlow'
import './loans.css'

type Editor =
  | { kind: 'terms'; loan?: Loan }
  | { kind: 'payment' | 'commitment'; loan: Loan; entryId?: string }
  | { kind: 'remove'; loan: Loan; field?: 'payments' | 'commitments'; entryId?: string }

export function LendingWorkspace() {
  const [loans, setLoans] = useState<Loan[]>([])
  const [loading, setLoading] = useState(true)
  const [storageError, setStorageError] = useState('')
  const [notice, setNotice] = useState('')
  const [editor, setEditor] = useState<Editor | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [asOf, setAsOf] = useState(todayLocal())
  const [selectedId, setSelectedId] = useState('')
  const [group, setGroup] = useState('')
  const [direction, setDirection] = useState('')

  const load = useCallback(() => loanRepository.list().then(setLoans, (reason: unknown) => {
    setStorageError(`Could not load loans. ${errorMessage(reason)} Saved records have not been cleared.`)
  }).finally(() => setLoading(false)), [])
  function reload() {
    setStorageError('')
    setLoading(true)
    void load()
  }
  useEffect(() => {
    void load()
    const blocked = () => setStorageError('Storage upgrade is blocked. Close other ledger tabs, then reload loans.')
    window.addEventListener('ledger-storage-blocked', blocked)
    return () => window.removeEventListener('ledger-storage-blocked', blocked)
  }, [load])

  async function save(input: LoanInput) {
    const saved = await loanRepository.save(input, editor?.loan)
    setLoans((current) => [...current.filter((item) => item.id !== saved.id), saved])
    setSelectedId(saved.id)
    setNotice('Loan history saved to this browser.')
    setEditor(null)
  }
  async function remove() {
    if (!editor || editor.kind !== 'remove' || busy) return
    setBusy(true)
    setActionError('')
    try {
      if (editor.field) {
        const saved = await loanRepository.save({
          ...editor.loan, [editor.field]: editor.loan[editor.field].filter((item) => item.id !== editor.entryId),
        }, editor.loan)
        setLoans((current) => current.map((item) => item.id === saved.id ? saved : item))
      } else {
        await loanRepository.remove(editor.loan)
        setLoans((current) => current.filter((item) => item.id !== editor.loan.id))
      }
      setEditor(null)
      setNotice('Selected record removed. Remaining history has been recalculated.')
    } catch (reason) {
      setActionError(`Not removed. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }
  function open(next: Editor) {
    setNotice('')
    setActionError('')
    setEditor(next)
  }
  const filtered = loans.filter((loan) => (!group || loan.platform === group) && (!direction || loan.direction === direction))
  const selected = filtered.find((loan) => loan.id === selectedId) ?? filtered[0]
  const balances = filtered.map((loan) => ({ loan, balance: calculateLoan(loan, asOf) }))
  const lent = balances.filter((item) => item.loan.direction === 'lent').reduce((total, item) => total + item.balance.principal, 0n)
  const borrowed = balances.filter((item) => item.loan.direction === 'borrowed').reduce((total, item) => total + item.balance.principal, 0n)
  const earned = balances.filter((item) => item.loan.direction === 'lent').reduce((total, item) => total + item.balance.interestPaid, 0n)
  const selectedBalance = selected ? calculateLoan(selected, asOf) : undefined
  const commitments = selected ? commitmentStatus(selected, asOf) : []
  const groups = [...new Set(loans.map((loan) => loan.platform))].sort()

  return (
    <section aria-labelledby="lending-title" className="lending-workspace">
      <div className="welcome">
        <div><p className="eyebrow">YOUR BIGGER FINANCIAL PICTURE</p><h1 id="lending-title">Lending &amp; Borrowing</h1><p>Principal, interest, and commitments. Kept separate from everyday income.</p></div>
        <button className="primary" disabled={loading || !!storageError} onClick={() => open({ kind: 'terms' })}>Add loan</button>
      </div>
      <details className="loan-rules">
        <summary>How your interest is calculated</summary>
        <p>Simple interest on unpaid principal only. Annual rate / 12 per complete loan-anniversary month.
          Partial months use days / 30, capped at one month. Anniversaries clamp to month-end, returning to the original day when possible.
          Payments exclude interest from their payment date onward and clear accrued interest before principal.
          Interest is rounded to the nearest rupee (half up); within a month, cumulative rounding prevents repeated payments from multiplying rounding errors.
          No interest on unpaid interest. The interest for a completed month is added before an anniversary-day payment.</p>
        <p>Enter every repayment from the original loan date. Same-day payments follow entry order.
          A closing amount assumes no additional payments beyond recorded history. No fees, tax, compounding, or defaults are modeled.</p>
      </details>
      {notice && <p className="notice" role="status">{notice}</p>}
      {storageError && <p className="error" role="alert">{storageError} <button className="text-button" onClick={reload}>Retry loans</button></p>}
      {loading ? <p role="status">Opening loans...</p> : !storageError && (
        <>
          <div className="loan-controls">
            <label>Calculate as of
              <input aria-label="Calculate loans as of" type="date" min="1000-01-01" max="9999-12-31" value={asOf}
                onChange={(event) => { if (isValidDate(event.target.value)) setAsOf(event.target.value) }} />
            </label>
            <label>Platform / group
              <select aria-label="Filter loan group" value={group} onChange={(event) => setGroup(event.target.value)}>
                <option value="">All groups</option>{groups.map((value) => <option key={value}>{value}</option>)}
              </select>
            </label>
            <label>Direction
              <select aria-label="Filter loan direction" value={direction} onChange={(event) => setDirection(event.target.value)}>
                <option value="">Both directions</option><option value="lent">I lent</option><option value="borrowed">I borrowed</option>
              </select>
            </label>
          </div>
          <p className="loan-muted">All figures below follow these filters and the calculation date. Actual payments after that date are excluded.</p>
          <section className="summary-grid" aria-label="Lending totals">
            <article className="summary-card balance"><p>Principal owed to you</p><strong>{formatMoney(lent)}</strong><span>Unpaid principal on money lent</span></article>
            <article className="summary-card"><p>Principal you owe</p><strong>{formatMoney(borrowed)}</strong><span>Unpaid principal on money borrowed</span></article>
            <article className="summary-card"><p>Actual interest received</p><strong className="income">{formatMoney(earned)}</strong><span>Excludes returned principal and projections</span></article>
          </section>
          <div className="loan-groups card">
            <h2>By person or platform group</h2>
            {!balances.length && <p className="loan-muted">{loans.length ? 'No matching loans. Change the filters.' : 'No loans yet. Start with an original loan, then add its repayment history.'}</p>}
            {groups.filter((value) => !group || group === value).map((value) => {
              const members = balances.filter((item) => item.loan.platform === value)
              if (!members.length) return null
              return <div className="loan-group" key={value}><h3>{value}</h3>
                <p>Principal owed to you: <strong>{formatMoney(members.filter((item) => item.loan.direction === 'lent').reduce((total, item) => total + item.balance.principal, 0n))}</strong>
                  {' '} &middot; Principal you owe: <strong>{formatMoney(members.filter((item) => item.loan.direction === 'borrowed').reduce((total, item) => total + item.balance.principal, 0n))}</strong></p>
                <div className="loan-select-list">{members.map(({ loan, balance }) => (
                  <button key={loan.id} className={`loan-select ${selected?.id === loan.id ? 'selected' : ''}`} aria-pressed={selected?.id === loan.id}
                    onClick={() => setSelectedId(loan.id)}>
                    <strong>{loan.name}</strong><span>{loan.direction === 'lent' ? 'Lent' : 'Borrowed'} &middot; {loan.annual_rate_bps / 100}% annually</span>
                    <span>{!balance.started ? 'Not started as of this date' : balance.total === 0n ? 'Settled' : `Amount to close: ${formatMoney(balance.total)}`}</span>
                  </button>
                ))}</div>
              </div>
            })}
          </div>
          {selected && selectedBalance && (
            <section className="card loan-detail" aria-labelledby="loan-detail-title">
              <div className="section-heading">
                <div><p className="eyebrow">{selected.direction === 'lent' ? 'MONEY YOU LENT' : 'MONEY YOU BORROWED'}</p><h2 id="loan-detail-title">{selected.name}</h2></div>
                <div className="loan-actions"><button className="text-button" onClick={() => open({ kind: 'terms', loan: selected })}>Edit loan terms</button>
                  <button className="text-button danger" onClick={() => open({ kind: 'remove', loan: selected })}>Delete loan</button></div>
              </div>
              <p className="loan-muted">{selected.platform} &middot; Original principal {formatMoney(selected.principal_paise)} &middot; Started {formatDate(selected.start_date)} &middot; Annual rate {selected.annual_rate_bps / 100}%</p>
              <dl className="loan-figures">
                <div><dt>Outstanding principal</dt><dd>{formatMoney(selectedBalance.principal)}</dd></div>
                <div><dt>Unpaid interest</dt><dd>{formatMoney(selectedBalance.interest)}</dd></div>
                <div className="closing-figure"><dt>Amount to close on {formatDate(asOf)}</dt><dd>{formatMoney(selectedBalance.total)}</dd></div>
                <div><dt>Principal repaid</dt><dd>{formatMoney(selectedBalance.principalPaid)}</dd></div>
                <div><dt>{selected.direction === 'lent' ? 'Interest received' : 'Interest paid'}</dt><dd>{formatMoney(selectedBalance.interestPaid)}</dd></div>
              </dl>
              <div className="section-heading"><h3>Actual repayment history</h3><button className="primary" onClick={() => open({ kind: 'payment', loan: selected })}>Record payment</button></div>
              {!selected.payments.length && <p className="loan-muted">No repayments recorded. Add all past payments, even if they were irregular.</p>}
              <ul className="loan-entry-list">{[...selected.payments].sort((a, b) => a.date.localeCompare(b.date)).map((payment) => {
                const allocation = selectedBalance.allocations.find((item) => item.id === payment.id)
                return <li key={payment.id}>
                  <div><strong>{formatMoney(payment.amount_paise)}</strong> &middot; {formatDate(payment.date)}
                    <p>{allocation ? `Principal ${formatMoney(allocation.principal_paise)} / interest ${formatMoney(allocation.interest_paise)}`
                      : 'After calculation date; excluded from the figures above.'}</p></div>
                  <div className="loan-actions">
                    <button className="text-button" aria-label={`Edit payment on ${payment.date}`} onClick={() => open({ kind: 'payment', loan: selected, entryId: payment.id })}>Edit</button>
                    <button className="text-button danger" aria-label={`Remove payment on ${payment.date}`} onClick={() => open({ kind: 'remove', loan: selected, field: 'payments', entryId: payment.id })}>Remove</button>
                  </div>
                </li>
              })}</ul>
              <div className="section-heading"><h3>Commitments &amp; overdue amounts</h3><button className="secondary" onClick={() => open({ kind: 'commitment', loan: selected })}>Add commitment</button></div>
              <p className="loan-muted">Use one final due date or several installments. Actual repayments satisfy the earliest commitment first, including early payments. Only the unfulfilled agreed amount becomes overdue, starting the day after its due date.</p>
              {!commitments.length && <p>No due dates agreed. Nothing will be marked overdue or projected automatically.</p>}
              <ul className="loan-entry-list">{commitments.map((commitment) => (
                <li key={commitment.id}>
                  <div><strong>{formatDate(commitment.date)} &middot; {formatMoney(commitment.amount_paise)}</strong>
                    <p className={commitment.overdue ? 'overdue' : ''}>{commitment.remaining === 0n ? 'Fulfilled / loan settled'
                      : `${commitment.overdue ? 'Overdue' : 'Pending'}: ${formatMoney(commitment.remaining)}`}</p></div>
                  <div className="loan-actions">
                    <button className="text-button" aria-label={`Edit commitment on ${commitment.date}`} onClick={() => open({ kind: 'commitment', loan: selected, entryId: commitment.id })}>Edit</button>
                    <button className="text-button danger" aria-label={`Remove commitment on ${commitment.date}`} onClick={() => open({ kind: 'remove', loan: selected, field: 'commitments', entryId: commitment.id })}>Remove</button>
                  </div>
                </li>
              ))}</ul>
            </section>
          )}
          <LoanCashFlow loans={filtered} asOf={asOf} />
          <p className="loan-muted">Loan principal and repayments are not automatically copied into General transactions, avoiding double-counting. General balance is not your combined net worth. Credit cards and SIP sections are still planned.</p>
          <button className="text-button" onClick={reload}>Reload loans</button>
        </>
      )}
      {editor && (
        <LoanDialog busy={busy} onCancel={() => setEditor(null)} title={editor.kind === 'terms' ? editor.loan ? 'Edit loan' : 'New loan'
          : editor.kind === 'remove' ? 'Remove saved record?' : editor.kind === 'payment' ? 'Record repayment' : 'Repayment commitment'}>
          {editor.kind === 'terms' && <LoanForm loan={editor.loan} onSave={save} onBusy={setBusy} />}
          {(editor.kind === 'payment' || editor.kind === 'commitment') && <LoanEntryForm loan={editor.loan} kind={editor.kind}
            entry={editor.loan[editor.kind === 'payment' ? 'payments' : 'commitments'].find((item) => item.id === editor.entryId)} onSave={save} onBusy={setBusy} />}
          {editor.kind === 'remove' && <>
            <p>This permanently removes {editor.field ? 'this entry' : `the loan "${editor.loan.name}" and its entire payment and commitment history`}. There is no undo or backup.</p>
            <p>Remaining payments will be recalculated and validated before saving.</p>
            {actionError && <p className="error" role="alert">{actionError}</p>}
            <button className="delete-button" disabled={busy} onClick={() => void remove()}>{busy ? 'Removing...' : 'Remove permanently'}</button>
          </>}
        </LoanDialog>
      )}
    </section>
  )
}
