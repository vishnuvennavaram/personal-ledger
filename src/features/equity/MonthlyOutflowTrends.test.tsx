import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MonthlyOutflowTrends } from './MonthlyOutflowTrends'
import type { MonthlyOutlookRow } from '../../lib/equitySip'

function row(month: string, expenses: bigint, investments: bigint): MonthlyOutlookRow {
  return {
    month, expenses, investments, totalOutflow: expenses + investments,
    homeLoan: 0n, personalLoan: 0n, insurance: 0n, creditCards: 0n,
    regularExpenses: expenses, p2p: 0n, chits: 0n,
  }
}

describe('monthly outflow chart', () => {
  it('stacks expense and investment heights proportionally and exposes exact amounts on focus and tap', () => {
    render(<MonthlyOutflowTrends month="2026-10" rows={[
      row('2026-09', 10000n, 30000n), row('2026-10', 20000n, 0n),
    ]} />)
    const bar = screen.getByRole('img', { name: 'Sept 26: Total ₹400.00, Expenses ₹100.00, Investments ₹300.00' })
    expect(bar.querySelector('.outlook-trend-expenses')).toHaveAttribute('height', '55')
    expect(bar.querySelector('.outlook-trend-investments')).toHaveAttribute('height', '165')
    expect(bar.querySelector('.outlook-trend-investments')).toHaveAttribute('y', '30')
    fireEvent.focus(bar)
    expect(document.querySelector('.outlook-trend-details')).toHaveTextContent('Sept 26: Total ₹400.00')
    fireEvent.click(screen.getByRole('img', { name: /^Oct 26:/ }))
    expect(document.querySelector('.outlook-trend-details')).toHaveTextContent('Oct 26: Total ₹200.00')
  })

  it('renders a clear zero-data state without invalid geometry', () => {
    const { container } = render(<MonthlyOutflowTrends month="2026-10" rows={[row('2026-10', 0n, 0n)]} />)
    expect(screen.getByText('No recorded or projected outflow in this period.')).toBeVisible()
    expect(container.innerHTML).not.toMatch(/NaN|Infinity/)
    expect(container.querySelector('.outlook-trend-zero')).toBeInTheDocument()
  })
})
