import { formatDate } from '../../lib/ledger'
import { completedLoanMonths } from '../../lib/loans'
import { formatLoanMoney } from '../../lib/money'

export function LoanBalanceSummary({ principal, interest, asOf, startDate }: {
  principal: bigint; interest: bigint; asOf: string; startDate?: string
}) {
  const months = startDate && asOf >= startDate ? completedLoanMonths(startDate, asOf) : 0
  const years = Math.floor(months / 12)
  const remainingMonths = months % 12
  const duration = [
    years ? `${years} ${years === 1 ? 'year' : 'years'}` : '',
    remainingMonths || !years ? `${remainingMonths} mon` : '',
  ].filter(Boolean).join(' ')
  return (
    <dl className="loan-figures">
      <div><dt>Outstanding principal</dt><dd>{formatLoanMoney(principal)}</dd></div>
      <div className="loan-summary-date">
        <dt>As of</dt>
        <dd><time dateTime={asOf}>{formatDate(asOf)}</time>
          {startDate && <span>{asOf < startDate ? 'Not started' : duration}</span>}
        </dd>
      </div>
      <div className="closing-figure"><dt>Amount to close</dt><dd>{formatLoanMoney(principal + interest)}</dd></div>
      <div><dt>Unpaid interest</dt><dd>{formatLoanMoney(interest)}</dd></div>
    </dl>
  )
}
