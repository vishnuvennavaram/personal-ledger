import { formatDate } from '../../lib/ledger'
import { completedLoanMonths } from '../../lib/loans'
import { formatLoanMoney } from '../../lib/money'

export function LoanBalanceSummary({ principal, interest, asOf, startDate }: {
  principal: bigint; interest: bigint; asOf: string; startDate?: string
}) {
  const months = startDate && asOf >= startDate ? completedLoanMonths(startDate, asOf) : 0
  const years = Math.floor(months / 12)
  const remainingMonths = months % 12
  const duration = `${years} ${years === 1 ? 'yr' : 'yrs'} ${remainingMonths} ${remainingMonths === 1 ? 'month' : 'months'}`
  const asOfLabel = <><time dateTime={asOf}>{formatDate(asOf)}</time>{startDate && <span>{asOf < startDate ? 'Not started' : duration}</span>}</>
  return (
    <>
      <div className="loan-balance-table-scroll">
        <table className="loan-balance-table" aria-label="Loan balance summary">
          <thead><tr>
            <th scope="col">Outstanding principal</th>
            <th scope="col">As of / Loan duration</th>
            <th scope="col">Amount to close</th>
            <th scope="col">Unpaid interest</th>
          </tr></thead>
          <tbody><tr>
            <td>{formatLoanMoney(principal)}</td>
            <td className="loan-summary-date">{asOfLabel}</td>
            <td className="closing-figure">{formatLoanMoney(principal + interest)}</td>
            <td>{formatLoanMoney(interest)}</td>
          </tr></tbody>
        </table>
      </div>
      <dl className="loan-balance-cards" aria-label="Loan balance summary">
        <div><dt>Outstanding principal</dt><dd>{formatLoanMoney(principal)}</dd></div>
        <div><dt>As of / Loan duration</dt><dd className="loan-summary-date">{asOfLabel}</dd></div>
        <div className="closing-figure"><dt>Amount to close</dt><dd>{formatLoanMoney(principal + interest)}</dd></div>
        <div><dt>Unpaid interest</dt><dd>{formatLoanMoney(interest)}</dd></div>
      </dl>
    </>
  )
}
