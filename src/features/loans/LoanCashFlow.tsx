import type { Loan } from '../../types/loan'
import { cashFlowByMonth } from '../../lib/loans'
import { formatCompactRupees, formatLoanMoney } from '../../lib/money'

function formatMonth(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number)
  return new Intl.DateTimeFormat('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' })
    .format(new Date(Date.UTC(year, monthNumber - 1, 1)))
    .replace(' ', '-')
}

export function LoanCashFlow({ loans, asOf, direction }: {
  loans: Loan[]
  asOf: string
  direction: 'lent' | 'borrowed'
}) {
  const allMonths = cashFlowByMonth(loans.map((loan) => ({ ...loan, commitments: [] })), asOf)
  const actual = direction === 'lent'
    ? {
      key: 'received' as const, interestKey: 'interestIn' as const,
      principalLabel: 'Principal received', interestLabel: 'Interest received',
      principalClass: 'principal-in', interestClass: 'interest-in',
    }
    : {
      key: 'paid' as const, interestKey: 'interestOut' as const,
      principalLabel: 'Principal paid', interestLabel: 'Interest paid',
      principalClass: 'principal-out', interestClass: 'interest-out',
    }
  const months = allMonths.map((month) => ({
    ...month,
    principal: month[actual.key] - month[actual.interestKey],
    interest: month[actual.interestKey],
  })).filter((month) => month.principal + month.interest > 0n)
  const max = months.reduce((value, month) => {
    const total = month.principal + month.interest
    return total > value ? total : value
  }, 1n)
  const height = (amount: bigint) => `${Number(amount * 10000n / max) / 100}%`
  const axisTicks = [max, max * 2n / 3n, max / 3n, 0n]

  return (
    <section className="loan-cash-flow" aria-labelledby="cash-flow-title">
      <h3 id="cash-flow-title">{direction === 'lent' ? 'Overall payments received' : 'Repayments made & interest paid'}</h3>
      {!months.length ? <p>No repayments recorded yet.</p> : <>
        <div className="chart-legend">
          <span><i className={actual.principalClass} aria-hidden="true" />{actual.principalLabel}</span>
          <span><i className={actual.interestClass} aria-hidden="true" />{actual.interestLabel}</span>
        </div>
        <div className="cash-flow-chart" role="group" aria-label="Monthly principal and interest repayment chart">
          <div className="cash-flow-axis" aria-label="Amount in Indian rupees">
            {axisTicks.map((tick, index) => (
              <span key={index} style={{ top: `${index * 100 / (axisTicks.length - 1)}%` }}>
                {formatCompactRupees(tick)}
              </span>
            ))}
          </div>
          <div className="cash-flow-plot">
            <div className="cash-flow-columns">
              {months.map((month) => {
                const label = formatMonth(month.month)
                const description = `${label}: ${actual.principalLabel} ${formatLoanMoney(month.principal)}, ${actual.interestLabel} ${formatLoanMoney(month.interest)}`
                return <div className="cash-flow-column-group" key={month.month}>
                  <div className="cash-flow-column" role="img" aria-label={description}>
                    <span className={`cash-flow-segment ${actual.principalClass}`} style={{ height: height(month.principal) }} />
                    <span className={`cash-flow-segment ${actual.interestClass}`} style={{ height: height(month.interest) }} />
                  </div>
                  <span className="cash-flow-month-label">{label}</span>
                </div>
              })}
            </div>
          </div>
        </div>
      </>}
    </section>
  )
}
