import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { todayLocal } from '../../lib/ledger'
import { loanAnniversary } from '../../lib/loans'
import { exampleLoan } from '../../test/loanFixtures'
import { LoanProjections } from './LoanProjections'

describe('projected savings chart', () => {
  it('omits the projection details disclosure', () => {
    render(<LoanProjections loans={[]} />)
    expect(screen.queryByText('Projection details')).not.toBeInTheDocument()
    expect(screen.queryByText(/All money currently pending/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Y-axis starts at/)).not.toBeInTheDocument()
    expect(screen.getByRole('img')).toBeVisible()
  })
  it('starts near the minimum with five-thousand-rupee ticks and plots only full savings totals', () => {
    render(<LoanProjections loans={[exampleLoan({ start_date: todayLocal() })]} />)
    const chart = screen.getByRole('img')
    expect(chart.querySelectorAll('polyline')).toHaveLength(1)
    expect(chart.querySelector('circle')).toHaveAttribute('cy', '230')
    expect(chart).toHaveTextContent('50k')
    expect(chart.querySelector('circle')).toHaveAttribute('aria-label', `${todayLocal()}, Projected savings: \u20b950,000`)
    expect(screen.queryByText('Monthly interest added')).not.toBeInTheDocument()
  })

  it('starts the chart at the original loan date instead of its updated timestamp', () => {
    const startDate = loanAnniversary(todayLocal(), -3)
    render(<LoanProjections loans={[exampleLoan({
      start_date: startDate,
      updated_at: `${todayLocal()}T12:00:00.000Z`,
    })]} />)
    expect(screen.getByRole('img').querySelector('circle'))
      .toHaveAttribute('aria-label', `${startDate}, Projected savings: \u20b950,000`)
  })

  it('handles flat and empty projections without invalid coordinates', () => {
    const view = render(<LoanProjections loans={[exampleLoan({ start_date: todayLocal(), annual_rate_bps: 0 })]} />)
    expect(screen.getByRole('img').querySelector('polyline')?.getAttribute('points')).not.toMatch(/NaN|Infinity/)
    view.rerender(<LoanProjections loans={[]} />)
    expect(screen.getByRole('img').querySelector('polyline')?.getAttribute('points')).not.toMatch(/NaN|Infinity/)
  })

  it('keeps axis tick counts bounded for large projected growth', () => {
    render(<LoanProjections loans={[exampleLoan({
      start_date: todayLocal(), principal_paise: 100000000, annual_rate_bps: 100000,
    })]} />)
    const chart = screen.getByRole('img')
    expect(chart.querySelectorAll('line[y1]')).toHaveLength(9)
    expect(chart.querySelector('polyline')?.getAttribute('points')).not.toMatch(/NaN|Infinity/)
  })
})
