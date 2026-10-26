import type { Loan } from '../../types/loan'
import { cashFlowByMonth } from '../../lib/loans'
import { formatLoanMoney } from '../../lib/money'
import { InfoDisclosure } from '../../components/InfoDisclosure'

export function LoanCashFlow({ loans, asOf }: { loans: Loan[]; asOf: string }) {
  const months = cashFlowByMonth(loans.map((loan) => ({ ...loan, commitments: [] })), asOf)
  const max = months.reduce((value, month) =>
    [month.received, month.paid, month.expectedIn, month.expectedOut].reduce((a, b) => a > b ? a : b, value), 1n)
  const series = [
    { key: 'received', label: 'Actual receipts', className: 'actual-in' },
    { key: 'paid', label: 'Actual payments', className: 'actual-out' },
  ] as const
  return (
    <section className="card loan-cash-flow" aria-labelledby="cash-flow-title">
      <h2 id="cash-flow-title">Repayment cash flow &amp; interest returns</h2>
      <InfoDisclosure className="compact-info">
        <summary>Cash flow details</summary>
        <div className="info-content">
          <p>Actual repayments through {asOf}, including returned principal and interest.
            Interest is broken out separately, not added again. Open Projections to see projected savings,
            including assumed repayment on commitment end dates.</p>
        </div>
      </InfoDisclosure>
      {!months.length ? <p>No repayments recorded yet.</p> : (
        <>
          <div className="chart-legend">{series.map((item) => <span key={item.key}><i className={item.className} aria-hidden="true" />{item.label}</span>)}</div>
          <div className="cash-flow-bars" role="img" aria-label="Monthly repayment cash flow chart. Exact amounts and actual interest returns appear in the table below.">
            {months.map((month) => (
              <div className="cash-flow-month" key={month.month}>
                <strong>{month.month}</strong>
                <div>{series.map((item) => <div key={item.key} className={`cash-bar ${item.className}`}
                  title={`${item.label}: ${formatLoanMoney(month[item.key])}`}
                  style={{ width: `${Number(month[item.key] * 10000n / max) / 100}%` }} />)}</div>
              </div>
            ))}
          </div>
          <div className="loan-table-scroll" role="region" aria-label="Monthly cash flow amounts" tabIndex={0}>
            <table className="loan-table">
              <thead><tr><th scope="col">Month</th>{series.map((item) => <th scope="col" key={item.key}>{item.label}</th>)}<th scope="col">Interest received</th><th scope="col">Interest paid</th></tr></thead>
              <tbody>{months.map((month) => <tr key={month.month}>
                <th scope="row">{month.month}</th>
                {series.map((item) => <td key={item.key}>{formatLoanMoney(month[item.key])}</td>)}
                <td>{formatLoanMoney(month.interestIn)}</td><td>{formatLoanMoney(month.interestOut)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}
