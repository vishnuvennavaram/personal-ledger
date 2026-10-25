import type { Loan } from '../../types/loan'
import { cashFlowByMonth } from '../../lib/loans'
import { formatMoney } from '../../lib/money'

export function LoanCashFlow({ loans, asOf }: { loans: Loan[]; asOf: string }) {
  const months = cashFlowByMonth(loans, asOf)
  const max = months.reduce((value, month) =>
    [month.received, month.paid, month.expectedIn, month.expectedOut].reduce((a, b) => a > b ? a : b, value), 1n)
  const series = [
    { key: 'received', label: 'Actual receipts', className: 'actual-in' },
    { key: 'paid', label: 'Actual payments', className: 'actual-out' },
    { key: 'expectedIn', label: 'Expected receipts', className: 'expected-in' },
    { key: 'expectedOut', label: 'Expected payments', className: 'expected-out' },
  ] as const
  return (
    <section className="card loan-cash-flow" aria-labelledby="cash-flow-title">
      <h2 id="cash-flow-title">Repayment cash flow &amp; interest returns</h2>
      <p className="loan-muted">Actual repayments through {asOf}, plus unpaid commitments due on or after that date.
        Estimates only: no assumed future payments, guarantees, or automatic reinvestment. Overdue commitments are shown separately, not moved into future months.</p>
      {!months.length ? <p>No payments or future commitments yet. Add agreed due dates to see a projection.</p> : (
        <>
          <div className="chart-legend">{series.map((item) => <span key={item.key}><i className={item.className} aria-hidden="true" />{item.label}</span>)}</div>
          <div className="cash-flow-bars" role="img" aria-label="Monthly repayment cash flow chart. Exact amounts and actual interest returns appear in the table below.">
            {months.map((month) => (
              <div className="cash-flow-month" key={month.month}>
                <strong>{month.month}</strong>
                <div>{series.map((item) => <div key={item.key} className={`cash-bar ${item.className}`}
                  title={`${item.label}: ${formatMoney(month[item.key])}`}
                  style={{ width: `${Number(month[item.key] * 10000n / max) / 100}%` }} />)}</div>
              </div>
            ))}
          </div>
          <div className="loan-table-scroll" role="region" aria-label="Monthly cash flow amounts" tabIndex={0}>
            <table className="loan-table">
              <caption>Whole-rupee repayments include principal and interest; interest is also broken out separately, not added again.</caption>
              <thead><tr><th scope="col">Month</th>{series.map((item) => <th scope="col" key={item.key}>{item.label}</th>)}<th scope="col">Interest received</th><th scope="col">Interest paid</th></tr></thead>
              <tbody>{months.map((month) => <tr key={month.month}>
                <th scope="row">{month.month}</th>
                {series.map((item) => <td key={item.key}>{formatMoney(month[item.key])}</td>)}
                <td>{formatMoney(month.interestIn)}</td><td>{formatMoney(month.interestOut)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}
