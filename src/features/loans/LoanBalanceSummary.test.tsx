import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { LoanBalanceSummary } from './LoanBalanceSummary'
import { LoanCashFlow } from './LoanCashFlow'

describe('compact loan summary', () => {
  it.each([
    ['2026-02-27', '0 mon'],
    ['2026-02-28', '1 mon'],
    ['2026-03-30', '1 mon'],
    ['2026-03-31', '2 mon'],
    ['2026-12-31', '11 mon'],
    ['2027-01-31', '1 year'],
    ['2027-02-28', '1 year 1 mon'],
    ['2028-02-29', '2 years 1 mon'],
    ['2026-01-01', 'Not started'],
  ])('shows completed anchored months on %s', (asOf, text) => {
    const view = render(<LoanBalanceSummary principal={5000000n} interest={50000n} asOf={asOf} startDate="2026-01-31" />)
    expect(screen.getByText(text)).toBeInTheDocument()
    expect([...view.container.querySelectorAll('dt')].map((node) => node.textContent))
      .toEqual(['Outstanding principal', 'As of', 'Amount to close', 'Unpaid interest'])
    expect(screen.getByText('Amount to close').parentElement).toHaveTextContent('\u20b950,500')
    expect(view.container.querySelector('time')).toHaveAttribute('dateTime', asOf)
  })

  it('hides cash-flow explanations until clicked and closes outside', async () => {
    render(<LoanCashFlow loans={[]} asOf="2026-03-10" />)
    const explanation = screen.getByText(/Actual repayments through/)
    expect(explanation).not.toBeVisible()
    await userEvent.click(screen.getByText('Cash flow details'))
    expect(explanation).toBeVisible()
    await userEvent.click(screen.getByRole('heading'))
    expect(explanation).not.toBeVisible()
  })
})
