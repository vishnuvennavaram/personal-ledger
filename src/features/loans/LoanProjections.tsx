import { useState } from 'react'
import type { Loan } from '../../types/loan'
import { todayLocal } from '../../lib/ledger'
import { loanAnniversary } from '../../lib/loans'
import { projectLoans } from '../../lib/loanProjections'
import { formatCompactMoney, formatLoanMoney } from '../../lib/money'
import { errorMessage } from '../../lib/errors'

export function LoanProjections({ loans }: { loans: Loan[] }) {
  const today = todayLocal()
  const firstDate = loans.filter((loan) => loan.direction === 'lent')
    .reduce((earliest, loan) => loan.start_date < earliest ? loan.start_date : earliest, today)
  const [until, setUntil] = useState(() => loanAnniversary(today, 12))
  let points: ReturnType<typeof projectLoans> = []
  let error = ''
  try {
    points = projectLoans(loans, today, until)
  } catch (reason) {
    error = errorMessage(reason)
  }
  const increment = 500000n
  const minimum = points.reduce((value, point) => point.total < value ? point.total : value, points[0]?.total ?? 0n)
  const maximum = points.reduce((value, point) => point.total > value ? point.total : value, minimum)
  const baseline = minimum / increment * increment
  const step = ((maximum - baseline + increment * 5n - 1n) / (increment * 5n) || 1n) * increment
  const intervals = Number((maximum - baseline + step - 1n) / step) || 1
  const ceiling = baseline + BigInt(intervals) * step
  const startTime = Date.parse(`${firstDate}T00:00:00Z`)
  const duration = Date.parse(`${until}T00:00:00Z`) - startTime
  const x = (date: string) => 62 + (Date.parse(`${date}T00:00:00Z`) - startTime) / duration * 316
  const y = (amount: bigint) => 230 - Number((amount - baseline) * 20000n / (ceiling - baseline)) / 100
  return (
    <section className="card loan-projections" aria-labelledby="projection-section-title">
      <h2 className="sr-only" id="projection-section-title">Lent loan projections</h2>
      <div className="section-heading">
        <h3>Projections</h3>
        <label className="projection-date">Until
          <input aria-label="Projection end date" type="date"
            min={new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)}
            max="9999-12-31" value={until} onChange={(event) => setUntil(event.target.value)} />
        </label>
      </div>
      {error ? <p role="alert" className="error">{error}</p> : <>
        <div className="chart-legend">
          <span><i className="projection-total" aria-hidden="true" />Projected savings</span>
        </div>
        {!loans.some((loan) => loan.direction === 'lent') && <p>No lent loans yet. Projected amounts are zero.</p>}
        <div className="projection-chart" role="region" aria-label="Projection graph" tabIndex={0}>
          <svg viewBox="0 0 410 290" role="img" aria-label="Projected savings over time, in INR">
            <title>Loan projection over time</title>
            <desc>Dates on the X-axis and projected savings in INR on the Y-axis.
              The Y-axis starts near the minimum projected amount rather than zero.
              Focus or hover over a point for its exact date and amount.</desc>
            {Array.from({ length: intervals + 1 }, (_, tick) => {
              const amount = baseline + step * BigInt(tick)
              return <g key={tick}>
                <line x1="62" x2="378" y1={y(amount)} y2={y(amount)} stroke="#dfe4db" />
                <text x="54" y={y(amount) + 4} textAnchor="end">{formatCompactMoney(amount)}</text>
              </g>
            })}
            <path d="M62 30 V230 H378" fill="none" stroke="#607064" />
            <text x="62" y="16">Amount (INR)</text>
            <text x="220" y="280" textAnchor="middle">Date / month</text>
            {points.filter((_, index) => index === 0 || index === points.length - 1
              || index === Math.floor((points.length - 1) / 2)).map((point) => (
              <g key={point.date}>
                <line x1={x(point.date)} x2={x(point.date)} y1="230" y2="236" stroke="#607064" />
                <text x={x(point.date)} y="254" textAnchor="middle">{point.date.slice(5).replace('-', '/')}<title>{point.date}</title></text>
              </g>
            ))}
              <g>
                <polyline fill="none" stroke="#577aa1" strokeWidth="3"
                  points={points.map((point) => `${x(point.date)},${y(point.total)}`).join(' ')} />
                {points.map((point) => (
                  <circle key={point.date} cx={x(point.date)} cy={y(point.total)} r="4"
                    fill="#577aa1" tabIndex={0}
                    aria-label={`${point.date}, Projected savings: ${formatLoanMoney(point.total)}`}>
                    <title>{point.date}: Projected savings {formatLoanMoney(point.total)}</title>
                  </circle>
                ))}
              </g>
          </svg>
        </div>
      </>}
    </section>
  )
}
