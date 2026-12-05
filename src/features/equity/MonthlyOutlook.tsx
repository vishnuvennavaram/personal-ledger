import { useCallback, useEffect, useRef, useState } from 'react'
import type { Transaction } from '../../types/transaction'
import { cardRepository, chitRepository, equitySipRepository, homeLoanRepository, personalLoanRepository, insuranceRepository, ledgerRepository, loanRepository } from '../../lib/db'
import { errorMessage } from '../../lib/errors'
import { defaultOutlookMonth, monthlyOutlookTrends, selectedMonthOutlook } from '../../lib/monthlyOutlook'
import type { OutlookData } from '../../lib/monthlyOutlook'
import { formatDate, todayLocal } from '../../lib/ledger'
import { formatMoney } from '../../lib/money'
import { calculateHomeLoan } from '../../lib/homeLoan'
import { chitSchedule } from '../../lib/chits'
import { insuranceReminders, insuranceRenewals } from '../../lib/insurance'
import { cardMonthOffset } from '../../lib/cards'
import { useSyncRefresh } from '../../lib/useSyncRefresh'
import { MonthlyOutflowTrends } from './MonthlyOutflowTrends'
import './equity.css'

export function MonthlyOutlook({ revision = 0, onEditRecurringIncome, onNavigateTo }: {
  revision?: number
  onEditRecurringIncome?: (transaction: Transaction) => void
  onNavigateTo?: (workspace: 'loans' | 'cards' | 'equity' | 'home' | 'chits' | 'insurance' | 'general', target?: 'home-loan' | 'personal-loan') => void
}) {
  const [data, setData] = useState<OutlookData | null>(null)
  const [month, setMonth] = useState(todayLocal().slice(0, 7))
  const [trendsOpen, setTrendsOpen] = useState(false)
  const [recurringDialogOpen, setRecurringDialogOpen] = useState(false)
  const manualMonth = useRef(false)
  const recurringDialog = useRef<HTMLDialogElement>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const load = useCallback(() => equitySipRepository.list().then(async (equity) => {
      const homeLoan = await homeLoanRepository.get()
      const personalLoan = await personalLoanRepository.get()
      const loans = await loanRepository.list()
      const chits = await chitRepository.list()
      const policies = await insuranceRepository.list()
      const month = todayLocal().slice(0, 7)
      const cards = await cardRepository.list({ from: cardMonthOffset(month, -11), to: month })
      const transactions = await ledgerRepository.list()
      const loaded: OutlookData = {
        transactions, portfolio: equity.portfolio, loans, cards: cards.payments,
        home: homeLoan ? calculateHomeLoan(homeLoan).rows : [],
        personal: personalLoan ? calculateHomeLoan(personalLoan).rows : [],
        chits: chits.flatMap((chit) => chitSchedule(chit)),
        insurance: policies.flatMap((policy) => insuranceRenewals(policy, `${month}-01`, '9999-12-31')),
        insuranceReminders: insuranceReminders(policies),
      }
      setData(loaded)
      if (!manualMonth.current) setMonth(defaultOutlookMonth(loaded))
    }).catch((reason: unknown) => {
      setLoadError(`Could not load monthly projections. ${errorMessage(reason)} Saved records have not been cleared.`)
    }).finally(() => setLoading(false)), [])
  useEffect(() => { void load() }, [load, revision])
  useEffect(() => {
    const dialog = recurringDialog.current
    if (!dialog) return
    if (recurringDialogOpen && !dialog.open) dialog.showModal()
    else if (!recurringDialogOpen && dialog.open) dialog.close()
  }, [recurringDialogOpen])
  const refreshAfterSync = useCallback(() => { void load() }, [load])
  useSyncRefresh(refreshAfterSync)
  function reload() {
    manualMonth.current = false
    setTrendsOpen(false)
    setLoading(true)
    setLoadError('')
    void load()
  }
  const projection = data ? selectedMonthOutlook(data, month) : null
  const recurringInflows = data?.transactions.filter((transaction) =>
    transaction.type === 'income' && transaction.recurrence_end_date) ?? []
  const current = todayLocal().slice(0, 7)
  const months = Array.from({ length: 241 }, (_, index) => cardMonthOffset(current, index - 120))
  for (const record of data?.transactions ?? []) {
    const recordedMonth = record.transaction_date.slice(0, 7)
    if (!months.includes(recordedMonth)) months.push(recordedMonth)
  }
  months.sort()
  const breakdown = projection ? [
    ['Lending', 'Investment', projection.p2p, projection.unpaid.p2p, 'loans'],
    ['Credit cards', 'Expense', projection.creditCards, projection.unpaid.creditCards, 'cards'],
    ['Investments', 'Investment', projection.sip, projection.unpaid.sip, 'equity'],
    ['Chits', 'Investment', projection.chits, projection.unpaid.chits, 'chits'],
    ['Home loan', 'Expense', projection.homeLoan, projection.unpaid.homeLoan, 'home', 'home-loan'],
    ['Personal loan', 'Expense', projection.personalLoan, projection.unpaid.personalLoan, 'home', 'personal-loan'],
    ['Insurance', 'Expense', projection.insurance, projection.unpaid.insurance, 'insurance'],
    ['Expenses', 'Expense', projection.regularExpenses, 0n, 'general'],
    ['Inflow', 'Income', projection.inflow, 0n, 'general'],
  ] as const : []
  return <section className="equity-workspace" aria-labelledby="outlook-title">
    <div className="welcome"><div className="page-heading-content">
      <div className="page-heading"><h1 id="outlook-title">Home</h1></div>
    </div></div>
    <div className="outlook-month-control">
    {trendsOpen ? <button className="secondary outlook-month-button" onClick={() => setTrendsOpen(false)}
      title="Back to monthly outlook">
      {new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
        .format(new Date(`${month}-01T00:00:00Z`))}
    </button> : <select id="outlook-month" aria-label="Outlook month" value={month} onChange={(event) => { manualMonth.current = true; setMonth(event.target.value) }}>
      {months.map((value) => <option key={value} value={value}>{new Intl.DateTimeFormat('en-IN', {
        month: 'long', year: 'numeric', timeZone: 'UTC',
      }).format(new Date(`${value}-01T00:00:00Z`))}</option>)}
    </select>}
    <button className="secondary outlook-trends-toggle" aria-expanded={trendsOpen} aria-controls="outlook-trends"
      onClick={() => setTrendsOpen((open) => !open)}>Trends</button>
    <p className="outlook-net-note">Net outflow = expenses + investments - inflow</p>
    </div>
    {!loading && !loadError && data && !trendsOpen && data.insuranceReminders.length > 0 && <section
      className="card outlook-insurance-reminders" aria-label="Insurance renewals due within 60 days">
      <h2>Insurance renewals - next 60 days</h2>
      <ul>{data.insuranceReminders.map((reminder) => <li key={`${reminder.policy.id}-${reminder.date}`}>
        <strong>{reminder.policy.name}</strong>
        <span>{formatDate(reminder.date)} · {reminder.daysUntilDue} days</span>
        <strong>{formatMoney(reminder.amount_paise, true)}</strong>
      </li>)}</ul>
    </section>}
    {loading ? <p role="status">Calculating monthly outlook...</p> : loadError ? <>
      <p className="error" role="alert">{loadError}</p>
      <button className="text-button" onClick={reload}>Retry loading</button>
    </> : trendsOpen && data ? <MonthlyOutflowTrends key={month} rows={monthlyOutlookTrends(data, month)} month={month} />
      : projection && <>
      <section className="summary-grid outlook-summary-grid" aria-label="Monthly projection totals">
        <article className="summary-card" aria-label="Net outflow">
          <p className="outlook-outflow-heading">Net outflow
            <span className="outlook-projection-icon" role="img" aria-label="Projected net outflow" title="Projected net outflow">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 12 6 8l3 2 5-6M10 4h4v4" /></svg>
            </span>
          </p>
          <strong>{formatMoney(projection.netOutflow, true)}</strong>
        </article>
        <article className="summary-card"><p>Investments</p><strong>{formatMoney(projection.investments, true)}</strong></article>
        <article className="summary-card"><p>Expenses</p><strong>{formatMoney(projection.expenses, true)}</strong></article>
        <article className="summary-card outlook-inflow-card">
          <div className="outlook-inflow-heading">
            <p>Inflow <span className="outlook-projection-icon" role="img" aria-label="Projected inflow" title="Projected inflow">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 12 6 8l3 2 5-6M10 4h4v4" /></svg>
            </span></p>
            <button className="text-button loan-icon-button outlook-inflow-edit" aria-label="Manage recurring inflows"
              title="Manage recurring inflows" aria-haspopup="dialog" aria-controls="recurring-inflows-dialog"
              onClick={() => setRecurringDialogOpen(true)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" /></svg>
            </button>
          </div>
          <strong>{formatMoney(projection.inflow, true)}</strong>
        </article>
      </section>
      <div className="loan-table-scroll" role="region" aria-label="Selected month breakdown" tabIndex={0}>
        <table className="loan-table"><thead><tr><th scope="col">Section</th><th scope="col">Type</th><th scope="col">Amount</th></tr></thead>
          <tbody>{breakdown.map(([label, type, amount, unpaid, workspace, target]) => <tr key={label}>
            <th scope="row">{onNavigateTo
              ? <button className="outlook-section-link" type="button"
                aria-label={`Open ${label}`} onClick={() => onNavigateTo(workspace, target)}>{label}</button>
              : label}</th><td>{type}</td><td>
              <span className={unpaid > 0n ? 'outlook-unpaid' : undefined}
                title={unpaid > 0n ? `${formatMoney(unpaid, true)} unpaid` : undefined}>
                {formatMoney(amount, true)}
                {unpaid > 0n && <span className="sr-only"> ({formatMoney(unpaid, true)} unpaid)</span>}
              </span>
              {unpaid > 0n && unpaid < amount && <small className="outlook-unpaid-remainder">{formatMoney(unpaid, true)} unpaid</small>}
            </td>
          </tr>)}</tbody>
        </table>
      </div>
    </>}
    <dialog ref={recurringDialog} id="recurring-inflows-dialog" className="editor-dialog outlook-recurring-dialog"
      aria-labelledby="recurring-inflows-title"
      onCancel={(event) => { event.preventDefault(); setRecurringDialogOpen(false) }}
      onClose={() => setRecurringDialogOpen(false)}>
      <div className="section-heading">
        <h2 id="recurring-inflows-title">Recurring inflows</h2>
        <button className="text-button" aria-label="Close recurring inflows" onClick={() => setRecurringDialogOpen(false)}>Close</button>
      </div>
      {recurringInflows.length ? <ul className="outlook-recurring-list">{recurringInflows.map((transaction) => (
        <li key={transaction.id}>
          <div>
            <strong>{transaction.description || transaction.category}</strong>
            <span>{transaction.category} · {formatMoney(transaction.amount_paise, true)}</span>
            <small>{formatDate(transaction.transaction_date)} · Monthly through {formatDate(transaction.recurrence_end_date!)}</small>
          </div>
          <button className="text-button" disabled={!onEditRecurringIncome}
            aria-label={`Edit recurring inflow ${transaction.description || transaction.category}`}
            onClick={() => {
              setRecurringDialogOpen(false)
              onEditRecurringIncome?.(transaction)
            }}>Edit</button>
        </li>
      ))}</ul> : <p>No recurring inflows. Add an income transaction and choose Repeat monthly.</p>}
    </dialog>
  </section>
}
