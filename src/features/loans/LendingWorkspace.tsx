import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { Loan, LoanInput } from '../../types/loan'
import { RecordTile } from '../../components/RecordTile'
import { loanRepository } from '../../lib/db'
import { errorMessage } from '../../lib/errors'
import { useSyncRefresh } from '../../lib/useSyncRefresh'
import { formatDate, isValidDate, todayLocal } from '../../lib/ledger'
import { calculateLoan, completedLoanMonths, totalLoanPrincipal } from '../../lib/loans'
import { formatLoanMoney } from '../../lib/money'
import { LoanAdvanceForm, LoanDialog, LoanEntryForm, LoanForm } from './LoanForms'
import { LoanCashFlow } from './LoanCashFlow'
import { LoanStatement } from './LoanStatement'
import { LoanDocuments } from './LoanDocuments'
import { LoanProjections } from './LoanProjections'
import './loans.css'

type Editor =
  | { kind: 'terms'; loan?: Loan }
  | { kind: 'payment'; loan: Loan; entryId?: string }
  | { kind: 'advance'; loan: Loan; entryId?: string }
  | { kind: 'remove'; loan: Loan; field?: 'payments' | 'advances'; entryId?: string }
  | { kind: 'deleteLoan'; loan?: Loan }

function loanAgeLabel(months: number): string {
  const years = Math.floor(months / 12)
  const remainingMonths = months % 12
  if (years && remainingMonths) return `${years} yr ${remainingMonths} months old`
  if (years) return `${years} yr old`
  return `${months} months old`
}

function LoanTotalTile({ direction, amount, onSelect }: {
  direction: Loan['direction']; amount: string; onSelect?: () => void
}) {
  const label = `Total ${direction === 'lent' ? 'lent' : 'borrowed'}`
  const content = <><p>{label}</p><strong>{amount}</strong></>
  return onSelect
    ? <button className="summary-card equity-clickable-tile loan-total-tile" aria-pressed="false" onClick={onSelect}>{content}</button>
    : <div className="summary-card loan-total-tile loan-total-detail-tile" role="group" aria-label={label}>{content}</div>
}

function LoanSummaryTile({ loan, balance, direction, asOf, onSelect, onPay, leadingAction, className = '' }: {
  loan: Loan
  balance: ReturnType<typeof calculateLoan>
  direction: Loan['direction']
  asOf: string
  onSelect?: () => void
  onPay: () => void
  leadingAction?: ReactNode
  className?: string
}) {
  return <RecordTile className={`loan-record-tile ${className}`} title={loan.name} onSelect={onSelect}
    leadingAction={leadingAction}
    amountLabel={direction === 'lent' ? 'Outstanding amount to receive' : 'Outstanding loan amount to pay'}
    amount={formatLoanMoney(balance.total)}
    actions={<button className="primary record-pay-button" aria-label={`Record payment for ${loan.name}`} onClick={onPay}>Pay</button>}
    metadata={<>
      <div className="record-tile-metadata-item"><span>Amount:</span><strong>{formatLoanMoney(totalLoanPrincipal(loan))}</strong></div>
      <div className="record-tile-metadata-item"><span>Started:</span><strong>{formatDate(loan.start_date)}</strong></div>
      <div className="record-tile-metadata-item"><span>Rate:</span><strong>{loan.annual_rate_bps / 100}%</strong></div>
      <div className="record-tile-metadata-item"><span>Age: </span><strong>{loanAgeLabel(completedLoanMonths(loan.start_date, asOf))}</strong></div>
    </>}
    details={<>
      <div className="record-tile-detail"><span>Pending principal</span><strong>{formatLoanMoney(balance.principal)}</strong></div>
      <div className="record-tile-detail"><span>Pending interest</span><strong>{formatLoanMoney(balance.interest)}</strong></div>
    </>}
  />
}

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
  const [editLoanOpen, setEditLoanOpen] = useState(false)
  const [editLoanId, setEditLoanId] = useState('')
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
  const refreshAfterSync = useCallback(() => { void load() }, [load])
  useSyncRefresh(refreshAfterSync)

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
    if (!editor || (editor.kind !== 'remove' && editor.kind !== 'deleteLoan') || busy) return
    const loan = editor.loan
    if (!loan) return
    setBusy(true)
    setActionError('')
    try {
      if (editor.kind === 'remove' && editor.field) {
        const input = editor.field === 'payments'
          ? { ...loan, payments: loan.payments.filter((item) => item.id !== editor.entryId) }
          : { ...loan, advances: (loan.advances ?? []).filter((item) => item.id !== editor.entryId) }
        const saved = await loanRepository.save(input, loan)
        setLoans((current) => current.map((item) => item.id === saved.id ? saved : item))
      } else {
        await loanRepository.remove(loan)
        onTransactionsChanged?.()
        setLoans((current) => current.filter((item) => item.id !== loan.id))
        if (selectedId === loan.id) {
          setSelectedId('')
          setOverall(false)
        }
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
  const selected = overall ? undefined : filtered.find((loan) => loan.id === selectedId)
  const balances = filtered.map((loan) => ({ loan, balance: calculateLoan(loan, asOf) }))
  const totalPrincipal = balances.reduce((total, item) => total + totalLoanPrincipal(item.loan), 0n)
  const totalRepaid = balances.reduce((total, item) => total + item.balance.paid, 0n)
  const totalInterestPaid = balances.reduce((total, item) => total + item.balance.interestPaid, 0n)
  const selectedBalance = selected ? calculateLoan(selected, asOf) : undefined
  const selectedAdvances = selected ? [
    { id: 'original', date: selected.start_date, amount_paise: selected.principal_paise, original: true },
    ...(selected.advances ?? []).map((advance) => ({ ...advance, original: false })),
  ].sort((a, b) => a.date.localeCompare(b.date)) : []

  return (
    <section aria-labelledby="lending-title" className="lending-workspace">
      <div className="welcome p2p-header">
        <h1 id="lending-title">P2P</h1>
        <div className="loan-actions p2p-section-tabs" role="group" aria-label="P2P sections">
          <button className="secondary projection-toggle" aria-pressed={!projections && direction === 'lent'}
            onClick={() => { setProjections(false); setDirection('lent'); setOverall(false); setSelectedId('') }}>Lent</button>
          <button className="secondary projection-toggle" aria-pressed={!projections && direction === 'borrowed'}
            onClick={() => { setProjections(false); setDirection('borrowed'); setOverall(false); setSelectedId('') }}>Borrowed</button>
        </div>
      </div>
      {notice && <p className="notice" role="status">{notice}</p>}
      {storageError && <p className="error" role="alert">{storageError} <button className="text-button" onClick={reload}>Retry loans</button></p>}
      {loading ? <p role="status">Opening loans...</p> : !storageError && (
        projections ? <LoanProjections loans={loans.filter((loan) => loan.direction === 'lent')} /> : <>
          <div className="loan-date-row">
            <label className="loan-as-of">Calculate as of
              <input aria-label="Calculate loans as of" type="date" min="1000-01-01" max="9999-12-31" value={asOf}
                onChange={(event) => { if (isValidDate(event.target.value)) setAsOf(event.target.value) }} />
            </label>
            <div className="loan-date-actions" role="group" aria-label="Loan actions">
              {!selected && !overall && direction === 'lent' && <button className="secondary loan-projections-button" aria-label="Projections of Lent" aria-pressed={projections}
                disabled={loading || !!storageError} onClick={() => { setDirection('lent'); setProjections(true) }}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19V5m0 14h17M7 15l4-4 3 2 6-7" /></svg>
                <span>Projections</span>
              </button>}
            </div>
          </div>
          {!selected && !overall && <section className="loan-groups card" aria-labelledby="personal-loans-title">
            <h2 className="sr-only" id="personal-loans-title">{direction === 'lent' ? 'Money lent' : 'Money borrowed'}</h2>
            {!balances.length && <p className="loan-muted">{loans.length ? `No ${direction === 'lent' ? 'lent' : 'borrowed'} loans yet.` : 'No loans yet. Start with an original loan, then add its repayment history.'}</p>}
            <div className="loan-group-header">
              <LoanTotalTile direction={direction} amount={formatLoanMoney(totalPrincipal)} onSelect={() => setOverall(true)} />
              <div className="loan-group-actions" role="group" aria-label="Loan management actions">
                <button className="primary" onClick={() => open({ kind: 'terms' })}>Add loan</button>
                <button className="secondary" disabled={!filtered.length}
                  onClick={() => { setEditLoanId(''); setEditLoanOpen(true) }}>Edit loan</button>
                <button className="secondary record-delete-trigger" disabled={!loans.length}
                  onClick={() => open({ kind: 'deleteLoan' })}>Delete loan</button>
              </div>
            </div>
            <div className="loan-tile-list" role="group" aria-label={`${direction === 'lent' ? 'Lent' : 'Borrowed'} loans`}>
              {balances.map(({ loan, balance }) => (
              <LoanSummaryTile key={loan.id} loan={loan} balance={balance} direction={direction} asOf={asOf}
                onSelect={() => { setSelectedId(loan.id); setOverall(false) }}
                onPay={() => open({ kind: 'payment', loan })} />
            ))}
            </div>
          </section>}
          {selected && selectedBalance && (
            <section className="card loan-detail loan-selected-detail" aria-label={selected.name}>
              <LoanSummaryTile loan={selected} balance={selectedBalance} direction={direction} asOf={asOf}
                className="loan-detail-summary-tile"
                leadingAction={<button className="secondary loan-back-button" aria-label="Back to all loans"
                  onClick={() => { setOverall(false); setSelectedId('') }}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6M9 12h12" /></svg>
                </button>}
                onPay={() => open({ kind: 'payment', loan: selected })} />
              <section className="loan-history loan-principal-advances" aria-label="Additional money">
                <div className="section-heading">
                  <h4>Additional money</h4>
                  <button className="primary loan-add-advance-button"
                    onClick={() => open({ kind: 'advance', loan: selected })}>Add money</button>
                </div>
                <ul className="loan-entry-list">{selectedAdvances.map((advance) => (
                  <li key={advance.id}>
                    <div className="loan-payment-header">
                      <div className="loan-payment-primary">
                        <span className="loan-payment-mark" aria-hidden="true">{advance.original ? '+' : '↗'}</span>
                        <time dateTime={advance.date}>{formatDate(advance.date)}</time>
                        <span className="loan-payment-separator" aria-hidden="true">|</span>
                        <span className="loan-payment-amount">{formatLoanMoney(advance.amount_paise)}</span>
                        <span className="loan-muted">{advance.original ? 'Original principal' : 'Additional principal'}</span>
                      </div>
                      {!advance.original && <div className="loan-actions">
                        <button className="text-button p2p-icon-button" aria-label={`Edit advance on ${advance.date}`}
                          title="Edit principal advance" onClick={() => open({ kind: 'advance', loan: selected, entryId: advance.id })}>
                          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" /></svg>
                        </button>
                        <button className="text-button danger p2p-icon-button" aria-label={`Remove advance on ${advance.date}`}
                          title="Remove principal advance" onClick={() => open({ kind: 'remove', loan: selected, field: 'advances', entryId: advance.id })}>
                          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18m-2 0-.9 14H5.9L5 6m4 0V4h6v2m-5 4v7m4-7v7" /></svg>
                        </button>
                      </div>}
                    </div>
                  </li>
                ))}</ul>
              </section>
              <div className="loan-statement-action">
                <LoanStatement key={`${selected.id}:${selected.updated_at}:${asOf}`} loan={selected} asOf={asOf} />
              </div>
              <section className="loan-history" aria-labelledby="loan-history-title">
                <div className="section-heading"><h4 id="loan-history-title">Actual repayment history</h4></div>
                {!selected.payments.length && <p className="loan-muted">No repayments recorded. Add all past payments, even if they were irregular.</p>}
                <ul className="loan-entry-list">{[...selected.payments].sort((a, b) => a.date.localeCompare(b.date)).map((payment) => {
                  const allocation = selectedBalance.allocations.find((item) => item.id === payment.id)
                  return <li key={payment.id}>
                    <div className="loan-payment-header">
                      <div className="loan-payment-primary">
                        <span className="loan-payment-mark" aria-hidden="true">↗</span>
                        <time dateTime={payment.date}>{formatDate(payment.date)}</time>
                        <span className="loan-payment-separator" aria-hidden="true">|</span>
                        <span className="loan-payment-amount">{formatLoanMoney(payment.amount_paise)}</span>
                      </div>
                      <div className="loan-actions">
                        <button className="text-button p2p-icon-button" aria-label={`Edit payment on ${payment.date}`}
                          title="Edit payment" onClick={() => open({ kind: 'payment', loan: selected, entryId: payment.id })}>
                          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" /></svg>
                        </button>
                        <button className="text-button danger p2p-icon-button" aria-label={`Remove payment on ${payment.date}`}
                          title="Remove payment" onClick={() => open({ kind: 'remove', loan: selected, field: 'payments', entryId: payment.id })}>
                          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18m-2 0-.9 14H5.9L5 6m4 0V4h6v2m-5 4v7m4-7v7" /></svg>
                        </button>
                      </div>
                    </div>
                    <div className="loan-payment-info">
                      <p>{allocation ? `Principal ${formatLoanMoney(allocation.principal_paise)} / interest ${formatLoanMoney(allocation.interest_paise)}`
                        : 'After calculation date; excluded from the figures above.'}</p>
                      {payment.interest_override_paise !== undefined && <span className="loan-muted">Manual split</span>}
                    </div>
                  </li>
                })}</ul>
              </section>
              <LoanDocuments key={selected.id} loanId={selected.id} />
            </section>
          )}
          {overall && <section className="card loan-detail loan-selected-detail" aria-labelledby="loan-totals-title">
            <div className="section-heading">
              <div className="loan-detail-title">
                <button className="secondary loan-back-button" aria-label="Back to all loans" onClick={() => setOverall(false)}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6M9 12h12" /></svg>
                </button>
                <span className="loan-detail-divider" aria-hidden="true">|</span>
                <h2 id="loan-totals-title">Total</h2>
              </div>
            </div>
            <LoanTotalTile direction={direction} amount={formatLoanMoney(totalPrincipal)} />
            <div className="loan-total-summary" role="group" aria-label="Overall loan totals">
              <div><span>{direction === 'lent' ? 'Interest earned so far' : 'Interest paid so far'}</span>
                <strong>{formatLoanMoney(totalInterestPaid)}</strong></div>
              <div><span>Total repaid so far</span><strong>{formatLoanMoney(totalRepaid)}</strong></div>
            </div>
            <LoanCashFlow loans={filtered} asOf={asOf} direction={direction} />
          </section>}
          <p className="loan-muted">Principal lent is recorded as a P2P investment; repayments are not automatically recorded. Borrowed principal is not an expense. Expenses and investments remain separate from this loan balance.</p>
        </>
      )}
      {editor && (
        <LoanDialog busy={busy} onCancel={() => setEditor(null)} className={editor.kind === 'payment' || editor.kind === 'advance' ? 'loan-entry-dialog' : ''}
          title={editor.kind === 'terms' ? editor.loan ? 'Edit loan' : 'New loan'
          : editor.kind === 'remove' ? 'Remove saved record?' : editor.kind === 'deleteLoan' ? 'Delete loan'
          : editor.kind === 'advance' ? editor.entryId ? 'Edit principal advance' : 'Add principal advance' : 'Record repayment'}>
          {editor.kind === 'terms' && <LoanForm loan={editor.loan} initialDirection={direction} onSave={save} onBusy={setBusy} />}
          {editor.kind === 'advance' && <LoanAdvanceForm loan={editor.loan}
            entry={editor.loan.advances?.find((item) => item.id === editor.entryId)} onSave={save} onBusy={setBusy} />}
          {editor.kind === 'payment' && <LoanEntryForm loan={editor.loan} kind="payment"
            entry={editor.loan.payments.find((item) => item.id === editor.entryId)} onSave={save} onBusy={setBusy} />}
          {editor.kind === 'deleteLoan' && <>
            <label htmlFor="delete-loan">Choose loan</label>
            <select id="delete-loan" value={editor.loan?.id ?? ''} onChange={(event) => {
              const loan = loans.find((item) => item.id === event.target.value)
              setEditor({ kind: 'deleteLoan', loan })
              setActionError('')
            }}>
              <option value="">Select a loan</option>
              {loans.map((loan) => <option key={loan.id} value={loan.id}>{loan.name} ({loan.direction})</option>)}
            </select>
            {editor.loan && <>
              <div className="loan-delete-warning" role="note">
                <strong>This action cannot be undone</strong>
                <span>“{editor.loan.name}”, its documents, repayment and commitment history, and linked lending record will be permanently deleted. There is no backup.</span>
              </div>
              {actionError && <p className="error" role="alert">{actionError}</p>}
              <button className="delete-button" disabled={busy} onClick={() => void remove()}>{busy ? 'Deleting...' : 'Delete permanently'}</button>
            </>}
          </>}
          {editor.kind === 'remove' && <>
            <p>This permanently removes {editor.field ? 'this entry' : `the loan "${editor.loan.name}", its documents, and its entire payment and commitment history`}. There is no undo or backup.</p>
            <p>Remaining payments will be recalculated and validated before saving.</p>
            {actionError && <p className="error" role="alert">{actionError}</p>}
            <button className="delete-button" disabled={busy} onClick={() => void remove()}>{busy ? 'Removing...' : 'Remove permanently'}</button>
          </>}
        </LoanDialog>
      )}
      {editLoanOpen && (
        <LoanDialog title="Edit loan" busy={busy} onCancel={() => setEditLoanOpen(false)} className="record-select-dialog">
          <label htmlFor="edit-loan">Choose loan</label>
          <select id="edit-loan" className="record-select-item" value={editLoanId}
            onChange={(event) => setEditLoanId(event.target.value)}>
            <option value="">Select a loan</option>
            {filtered.map((loan) => <option key={loan.id} value={loan.id}>{loan.name}</option>)}
          </select>
          <button className="primary full-width" disabled={!editLoanId} onClick={() => {
            const loan = filtered.find((item) => item.id === editLoanId)
            if (!loan) return
            setEditLoanOpen(false)
            open({ kind: 'terms', loan })
          }}>Edit selected loan</button>
        </LoanDialog>
      )}
    </section>
  )
}
