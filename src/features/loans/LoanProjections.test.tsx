import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { todayLocal } from '../../lib/ledger'
import { exampleLoan } from '../../test/loanFixtures'
import { LoanProjections } from './LoanProjections'

describe('projected savings chart', () => {
  it('hides explanations until clicked and closes them on an outside click', async () => {
    render(<LoanProjections loans={[]} />)
    const explanation = screen.getByText(/All money currently pending/)
    const axis = screen.getByText(/Y-axis starts at/)
    expect(explanation).not.toBeVisible()
    expect(axis).not.toBeVisible()
    await userEvent.click(screen.getByText('Projection details'))
    expect(explanation).toBeVisible()
    expect(axis).toBeVisible()
    await userEvent.click(screen.getByRole('heading', { name: 'Projections' }))
    expect(explanation).not.toBeVisible()
    expect(screen.getByRole('img')).toBeVisible()
  })
  it('starts near the minimum with five-thousand-rupee ticks and plots only full savings totals', () => {
    render(<LoanProjections loans={[exampleLoan({ start_date: todayLocal() })]} />)
    const chart = screen.getByRole('img')
    expect(screen.getByText(/Y-axis starts at/)).toHaveTextContent('Y-axis starts at \u20b950,000')
    expect(screen.getByText(/Steps:/)).toHaveTextContent('Steps: \u20b95,000')
    expect(chart.querySelectorAll('polyline')).toHaveLength(1)
    expect(chart.querySelector('circle')).toHaveAttribute('cy', '230')
    expect(chart).toHaveTextContent('50k')
    expect(chart.querySelector('circle')).toHaveAttribute('aria-label', `${todayLocal()}, Projected savings: \u20b950,000`)
    expect(screen.queryByText('Monthly interest added')).not.toBeInTheDocument()
  })

  it('handles flat and empty projections without invalid coordinates', () => {
    const view = render(<LoanProjections loans={[exampleLoan({ start_date: todayLocal(), annual_rate_bps: 0 })]} />)
    expect(screen.getByRole('img').querySelector('polyline')?.getAttribute('points')).not.toMatch(/NaN|Infinity/)
    view.rerender(<LoanProjections loans={[]} />)
    expect(screen.getByText(/Y-axis starts at/)).toHaveTextContent('Y-axis starts at \u20b90')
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
