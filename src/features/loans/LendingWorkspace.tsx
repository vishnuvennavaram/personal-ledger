import { useCallback, useEffect, useState } from 'react'
import type { Loan, LoanInput } from '../../types/loan'
import { loanRepository } from '../../lib/db'
import { errorMessage } from '../../lib/errors'
import { formatDate, isValidDate, todayLocal } from '../../lib/ledger'
import { calculateLoan } from '../../lib/loans'
import { formatLoanMoney } from '../../lib/money'
import { LoanDialog, LoanEntryForm, LoanForm } from './LoanForms'
import { LoanCashFlow } from './LoanCashFlow'
import { LoanStatement } from './LoanStatement'
import { LoanDocuments } from './LoanDocuments'
import { LoanBalanceSummary } from './LoanBalanceSummary'
import { LoanProjections } from './LoanProjections'
import './loans.css'
import { InfoDisclosure } from '../../components/InfoDisclosure'

type Editor =
  | { kind: 'terms'; loan?: Loan }
  | { kind: 'payment'; loan: Loan; entryId?: string }
  | { kind: 'remove'; loan: Loan; field?: 'payments'; entryId?: string }

interface Props {
  onTransactionsChanged?: () => void
}

export function LendingWorkspace({ onTransactionsChanged }: Props) {
  const [loans, setLoans] = useState<Loan[]>([])
  const [loading, setLoading] = useState(true)
  const [storageError, setStorageError] = useState('')
  const [notice, setNotice] = useState('')
  const [editor, setEditor] = useState<Editor | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [asOf, setAsOf] = useState(todayLocal())
  const [selectedId, setSelectedId] = useState('')
  const [overall, setOverall] = useState(false)
  const [direction, setDirection] = useState<'lent' | 'borrowed'>('lent')
  const [projections, setProjections] = useState(false)

  const load = useCallback(() => loanRepository.list().then(setLoans, (reason: unknown) => {
    setStorageError(`Could not load loans. ${errorMessage(reason)} Saved records have not been cleared.`)
  }).finally(() => setLoading(false)), [])
  function reload() {
    setAsOf(todayLocal())
    setSelectedId('')
    setOverall(false)
    setDirection('lent')
    setProjections(false)
    setNotice('')
    setActionError('')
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
    onTransactionsChanged?.()
    setLoans((current) => [...current.filter((item) => item.id !== saved.id), saved])
    setDirection(saved.direction)
    setSelectedId(saved.id)
    setOverall(false)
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
        onTransactionsChanged?.()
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
  const filtered = loans.filter((loan) => loan.direction === direction)
  const selected = overall ? undefined : filtered.find((loan) => loan.id === selectedId) ?? filtered[0]
  const balances = filtered.map((loan) => ({ loan, balance: calculateLoan(loan, asOf) }))
  const principal = balances.reduce((total, item) => total + item.balance.principal, 0n)
  const pendingInterest = balances.reduce((total, item) => total + item.balance.interest, 0n)
  const selectedBalance = selected ? calculateLoan(selected, asOf) : undefined

  return (
    <section aria-labelledby="lending-title" className="lending-workspace">
      <div className="welcome">
        <div className="p2p-heading page-heading-content">
          <div className="page-heading"><h1 id="lending-title">P2P</h1></div>
          <InfoDisclosure className="compact-info">
            <summary>About P2P</summary>
            <div className="info-content"><p>Personal loans with friends, family, and people you know.</p></div>
          </InfoDisclosure>
          <InfoDisclosure className="compact-info">
            <summary>Interest calculation</summary>
            <div className="info-content">
              <p>Simple interest on unpaid principal only. Annual rate / 12 per complete loan-anniversary month.
                Partial months use days / 30, capped at one month. Anniversaries clamp to month-end and return to the original day when possible.</p>
              <p>Interest is accrued up to the payment date, then the payment clears interest before principal by default.
                You can adjust the split; unpaid interest stays pending without compounding. Reduced principal affects subsequent interest.</p>
              <p>Interest is rounded to the nearest rupee (half up), using cumulative rounding within each month.
                Completed-month interest is added before an anniversary-day payment.</p>
              <p>Enter every repayment from the original loan date. Same-day payments follow entry order.
                Closing estimates assume no further payments. No fees, tax, compounding, or defaults are modeled.</p>
            </div>
          </InfoDisclosure>
        </div>
        <div className="loan-actions p2p-section-tabs" role="group" aria-label="P2P sections">
          <button className="secondary projection-toggle" aria-pressed={!projections && direction === 'lent'}
            onClick={() => { setProjections(false); setDirection('lent'); setOverall(false); setSelectedId('') }}>Lent</button>
          <button className="secondary projection-toggle" aria-pressed={!projections && direction === 'borrowed'}
            onClick={() => { setProjections(false); setDirection('borrowed'); setOverall(false); setSelectedId('') }}>Borrowed</button>
          <button className="secondary projection-toggle" aria-pressed={projections} disabled={loading || !!storageError}
            onClick={() => { setDirection('lent'); setProjections(true) }}>Projections of Lent</button>
        </div>
      </div>
      {notice && <p className="notice" role="status">{notice}</p>}
      {storageError && <p className="error" role="alert">{storageError} <button className="text-button" onClick={reload}>Retry loans</button></p>}
      {loading ? <p role="status">Opening loans...</p> : !storageError && (
        projections ? <LoanProjections loans={loans.filter((loan) => loan.direction === 'lent')} /> : <>
          <section className="loan-groups card" aria-labelledby="personal-loans-title">
            <div className="section-heading">
              <h2 id="personal-loans-title">{direction === 'lent' ? 'Money lent' : 'Money borrowed'}</h2>
              <button className="primary" onClick={() => open({ kind: 'terms' })}>Add loan</button>
            </div>
            {!balances.length && <p className="loan-muted">{loans.length ? `No ${direction === 'lent' ? 'lent' : 'borrowed'} loans yet.` : 'No loans yet. Start with an original loan, then add its repayment history.'}</p>}
            <div className="loan-select-list">
              <button className={`loan-select ${overall || !selected ? 'selected' : ''}`} aria-pressed={overall || !selected}
                onClick={() => setOverall(true)}><strong>Total {direction === 'lent' ? 'lent' : 'borrowed'}</strong>
                <span>Principal and accrued interest</span></button>
              {balances.map(({ loan, balance }) => (
              <button key={loan.id} className={`loan-select ${selected?.id === loan.id ? 'selected' : ''}`} aria-pressed={selected?.id === loan.id}
                onClick={() => { setSelectedId(loan.id); setOverall(false) }}>
                <strong>{loan.name}</strong><span>{loan.direction === 'lent' ? 'Lent' : 'Borrow'} &middot; {loan.annual_rate_bps / 100}% annually</span>
                <span>{!balance.started ? 'Not started as of this date' : balance.total === 0n ? 'Settled' : `Amount to close: ${formatLoanMoney(balance.total)}`}</span>
              </button>
            ))}</div>
          </section>
          <div className="loan-controls">
            <label>Calculate as of
              <input aria-label="Calculate loans as of" type="date" min="1000-01-01" max="9999-12-31" value={asOf}
                onChange={(event) => { if (isValidDate(event.target.value)) setAsOf(event.target.value) }} />
            </label>
          </div>
          <p className="loan-muted">Loan cards, details, and totals follow this section and calculation date. Actual payments after that date are excluded.</p>
          {selected && selectedBalance && (
            <section className="card loan-detail" aria-labelledby="loan-detail-title">
              <div className="section-heading">
                <div><p className="eyebrow">{selected.direction === 'lent' ? 'MONEY YOU LENT' : 'MONEY YOU BORROWED'}</p><h2 id="loan-detail-title">{selected.name}</h2></div>
                <div className="loan-actions"><button className="text-button" onClick={() => open({ kind: 'terms', loan: selected })}>Edit terms</button>
                  <button className="text-button danger" onClick={() => open({ kind: 'remove', loan: selected })}>Delete</button></div>
              </div>
              <p className="loan-muted">Original principal {formatLoanMoney(selected.principal_paise)} &middot; Started {formatDate(selected.start_date)} &middot; Annual rate {selected.annual_rate_bps / 100}%</p>
              <LoanBalanceSummary principal={selectedBalance.principal} interest={selectedBalance.interest}
                asOf={asOf} startDate={selected.start_date} />
              <div className="section-heading"><h3>Actual repayment history</h3><button className="primary" onClick={() => open({ kind: 'payment', loan: selected })}>Record payment</button></div>
              {!selected.payments.length && <p className="loan-muted">No repayments recorded. Add all past payments, even if they were irregular.</p>}
              <ul className="loan-entry-list">{[...selected.payments].sort((a, b) => a.date.localeCompare(b.date)).map((payment) => {
                const allocation = selectedBalance.allocations.find((item) => item.id === payment.id)
                return <li key={payment.id}>
                  <div><strong>{formatLoanMoney(payment.amount_paise)}</strong> &middot; {formatDate(payment.date)}
                    <p>{allocation ? `Principal ${formatLoanMoney(allocation.principal_paise)} / interest ${formatLoanMoney(allocation.interest_paise)}`
                      : 'After calculation date; excluded from the figures above.'}</p></div>
                  {payment.interest_override_paise !== undefined && <span className="loan-muted">Manual split</span>}
                  <div className="loan-actions">
                    <button className="text-button" aria-label={`Edit payment on ${payment.date}`} onClick={() => open({ kind: 'payment', loan: selected, entryId: payment.id })}>Edit</button>
                    <button className="text-button danger" aria-label={`Remove payment on ${payment.date}`} onClick={() => open({ kind: 'remove', loan: selected, field: 'payments', entryId: payment.id })}>Remove</button>
                  </div>
                </li>
              })}</ul>
            </section>
          )}
          {!selected && <section className="card loan-detail" aria-label="P2P totals">
            <LoanBalanceSummary principal={principal} interest={pendingInterest} asOf={asOf} />
            <p className="loan-muted">These totals include {direction === 'lent' ? 'money you lent' : 'money you borrowed'} only.</p>
          </section>}
          {selected && <LoanDocuments key={selected.id} loanId={selected.id} />}
          <LoanCashFlow loans={selected ? [selected] : filtered.filter((loan) => loan.direction === 'lent')} asOf={asOf} />
          {selected && <LoanStatement key={`${selected.id}:${selected.updated_at}:${asOf}`} loan={selected} asOf={asOf} />}
          <p className="loan-muted">Principal lent is recorded as a P2P investment; repayments are not automatically recorded. Borrowed principal is not an expense. Expenses and investments remain separate from this loan balance.</p>
        </>
      )}
      {editor && (
        <LoanDialog busy={busy} onCancel={() => setEditor(null)} title={editor.kind === 'terms' ? editor.loan ? 'Edit loan' : 'New loan'
          : editor.kind === 'remove' ? 'Remove saved record?' : 'Record repayment'}>
          {editor.kind === 'terms' && <LoanForm loan={editor.loan} initialDirection={direction} onSave={save} onBusy={setBusy} />}
          {editor.kind === 'payment' && <LoanEntryForm loan={editor.loan} kind="payment"
            entry={editor.loan.payments.find((item) => item.id === editor.entryId)} onSave={save} onBusy={setBusy} />}
          {editor.kind === 'remove' && <>
            <p>This permanently removes {editor.field ? 'this entry' : `the loan "${editor.loan.name}", its documents, and its entire payment and commitment history`}. There is no undo or backup.</p>
            <p>Remaining payments will be recalculated and validated before saving.</p>
            {actionError && <p className="error" role="alert">{actionError}</p>}
            <button className="delete-button" disabled={busy} onClick={() => void remove()}>{busy ? 'Removing...' : 'Remove permanently'}</button>
          </>}
        </LoanDialog>
      )}
    </section>
  )
}
