import { useState } from 'react'
import type { MonthlyOutlookRow } from '../../lib/equitySip'
import { formatCompactRupees, formatMoney } from '../../lib/money'

interface Props {
  rows: MonthlyOutlookRow[]
  month: string
}

function monthLabel(month: string) {
  return new Intl.DateTimeFormat('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' })
    .format(new Date(`${month}-01T00:00:00Z`))
}

export function MonthlyOutflowTrends({ rows, month }: Props) {
  const [activeMonth, setActiveMonth] = useState(month)
  const active = rows.find((row) => row.month === activeMonth) ?? rows.find((row) => row.month === month)!
  const maximum = rows.reduce((max, row) => row.totalOutflow > max ? row.totalOutflow : max, 0n)
  const scale = maximum || 1n
  const height = (amount: bigint) => Number(amount * 22000n / scale) / 100
  const details = (row: MonthlyOutlookRow) =>
    `${monthLabel(row.month)}: Total ${formatMoney(row.totalOutflow, true)}, Expenses ${formatMoney(row.expenses, true)}, Investments ${formatMoney(row.investments, true)}`

  return <section id="outlook-trends" className="card outlook-trends" aria-labelledby="outlook-trends-title">
    <div className="section-heading">
      <h2 id="outlook-trends-title">Monthly outflow trends</h2>
      <div className="outlook-trends-legend">
        <span><i className="outlook-trend-expenses" />Expenses</span>
        <span><i className="outlook-trend-investments" />Investments</span>
      </div>
    </div>
    <div className="outlook-trends-scroll" role="region" aria-label="Monthly outflow bar chart" tabIndex={0}>
      <svg viewBox="0 0 840 310" aria-label="Monthly expenses and investments stacked by month">
        {[0, 1, 2, 3, 4].map((tick) => {
          const y = 250 - tick * 55
          return <g key={tick} aria-hidden="true">
            <line x1="78" x2="828" y1={y} y2={y} className="outlook-trend-grid" />
            <text x="68" y={y + 4} textAnchor="end">{formatCompactRupees(maximum * BigInt(tick) / 4n)}</text>
          </g>
        })}
        {rows.map((row, index) => {
          const x = 90 + index * 61
          const expenses = height(row.expenses)
          const investments = height(row.investments)
          return <g key={row.month} role="img" aria-label={details(row)} tabIndex={0}
            className="outlook-trend-bar" onFocus={() => setActiveMonth(row.month)}
            onMouseEnter={() => setActiveMonth(row.month)} onClick={() => setActiveMonth(row.month)}>
            <title>{details(row)}</title>
            <rect x={x - 5} y="20" width="46" height="238" fill="transparent" />
            <rect x={x} y={250 - expenses} width="36" height={expenses} className="outlook-trend-expenses" />
            <rect x={x} y={250 - expenses - investments} width="36" height={investments} className="outlook-trend-investments" />
            {row.totalOutflow === 0n && <line x1={x} x2={x + 36} y1="250" y2="250" className="outlook-trend-zero" />}
            <text x={x + 18} y="280" textAnchor="middle" className={row.month === month ? 'outlook-trend-selected' : undefined}>
              {monthLabel(row.month)}
            </text>
          </g>
        })}
      </svg>
    </div>
    {maximum === 0n && <p className="loan-muted">No recorded or projected outflow in this period.</p>}
    <p className="outlook-trend-details" aria-live="polite">{details(active)}</p>
  </section>
}
