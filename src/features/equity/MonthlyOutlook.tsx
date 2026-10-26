import { useCallback, useEffect, useRef, useState } from 'react'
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

export function MonthlyOutlook() {
  const [data, setData] = useState<OutlookData | null>(null)
  const [month, setMonth] = useState(todayLocal().slice(0, 7))
  const [trendsOpen, setTrendsOpen] = useState(false)
  const manualMonth = useRef(false)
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
  useEffect(() => { void load() }, [load])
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
  const current = todayLocal().slice(0, 7)
  const months = Array.from({ length: 241 }, (_, index) => cardMonthOffset(current, index - 120))
  for (const record of data?.transactions ?? []) {
    const recordedMonth = record.transaction_date.slice(0, 7)
    if (!months.includes(recordedMonth)) months.push(recordedMonth)
  }
  months.sort()
  const breakdown = projection ? [
    ['P2P repayments', 'Investment', projection.p2p, projection.unpaid.p2p],
    ['Credit cards', 'Expense', projection.creditCards, projection.unpaid.creditCards],
    ['SIP', 'Investment', projection.sip, projection.unpaid.sip],
    ['Chits', 'Investment', projection.chits, projection.unpaid.chits],
    ['Home loan', 'Expense', projection.homeLoan, projection.unpaid.homeLoan],
    ['Personal loan', 'Expense', projection.personalLoan, projection.unpaid.personalLoan],
    ['Insurance', 'Expense', projection.insurance, projection.unpaid.insurance],
    ['Expenses', 'Expense', projection.regularExpenses, 0n],
  ] as const : []
  return <section className="equity-workspace" aria-labelledby="outlook-title">
    <div className="welcome"><div className="page-heading-content">
      <div className="page-heading"><h1 id="outlook-title">Monthly Outlook</h1></div>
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
      <section className="summary-grid" aria-label="Monthly projection totals">
        <article className="summary-card"><p>Projected outflow</p><strong>{formatMoney(projection.totalOutflow, true)}</strong></article>
        <article className="summary-card"><p>Investments</p><strong>{formatMoney(projection.investments, true)}</strong></article>
        <article className="summary-card"><p>Expenses</p><strong>{formatMoney(projection.expenses, true)}</strong></article>
      </section>
      <div className="loan-table-scroll" role="region" aria-label="Selected month breakdown" tabIndex={0}>
        <table className="loan-table"><thead><tr><th scope="col">Section</th><th scope="col">Type</th><th scope="col">Amount</th></tr></thead>
          <tbody>{breakdown.map(([label, type, amount, unpaid]) => <tr key={label}>
            <th scope="row">{label}</th><td>{type}</td><td>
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
  </section>
}
