import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { LoanBalanceSummary } from './LoanBalanceSummary'
import { LoanCashFlow } from './LoanCashFlow'
import { exampleLoan, payment } from '../../test/loanFixtures'

describe('compact loan summary', () => {
  it.each([
    ['2026-02-27', '0 yrs 0 months'],
    ['2026-02-28', '0 yrs 1 month'],
    ['2026-03-30', '0 yrs 1 month'],
    ['2026-03-31', '0 yrs 2 months'],
    ['2026-12-31', '0 yrs 11 months'],
    ['2027-01-31', '1 yr 0 months'],
    ['2027-02-28', '1 yr 1 month'],
    ['2028-02-29', '2 yrs 1 month'],
    ['2026-01-01', 'Not started'],
  ])('shows completed anchored months on %s', (asOf, text) => {
    const view = render(<LoanBalanceSummary principal={5000000n} interest={50000n} asOf={asOf} startDate="2026-01-31" />)
    const table = screen.getByRole('table', { name: 'Loan balance summary' })
    expect(within(table).getByText(text)).toBeInTheDocument()
    expect([...table.querySelectorAll('th')].map((node) => node.textContent))
      .toEqual(['Outstanding principal', 'As of / Loan duration', 'Amount to close', 'Unpaid interest'])
    expect(table.querySelector('tbody tr')?.querySelectorAll('td')[2]).toHaveTextContent('\u20b950,500')
    expect(view.container.querySelector('time')).toHaveAttribute('dateTime', asOf)
    const mobileCards = view.container.querySelector('.loan-balance-cards')
    expect(mobileCards).toHaveTextContent('Outstanding principal')
    expect(mobileCards).toHaveTextContent('As of / Loan duration')
    expect(mobileCards).toHaveTextContent(text)
    expect(mobileCards).toHaveTextContent('Amount to close')
    expect(mobileCards).toHaveTextContent('Unpaid interest')
  })

  it('shows vertical monthly bars split into principal and interest', () => {
    render(<LoanCashFlow loans={[exampleLoan({ payments: [payment('p', '2026-02-10', 10000)] })]}
      asOf="2026-03-10" direction="lent" />)
    expect(screen.getByRole('heading', { name: 'Overall payments received' })).toBeInTheDocument()
    const chart = screen.getByRole('group', { name: 'Monthly principal and interest repayment chart' })
    expect(within(chart).getByRole('img', {
      name: /Feb-26: Principal received .* Interest received/,
    })).toBeInTheDocument()
    expect(within(chart).getByLabelText('Amount in Indian rupees')).toHaveTextContent('₹10K')
    expect(within(chart).getByLabelText('Amount in Indian rupees')).toHaveTextContent('₹0')
    expect(within(chart).getByText('Feb-26')).toBeInTheDocument()
    expect(within(chart).getByRole('img', {
      name: /Principal received ₹9,500, Interest received ₹500/,
    })).toBeInTheDocument()
    expect(screen.getByText('Principal received')).toBeInTheDocument()
    expect(screen.getByText('Interest received')).toBeInTheDocument()
  })

  it('uses lakh notation for large chart-axis values', () => {
    render(<LoanCashFlow loans={[exampleLoan({
      principal_paise: 20000000, payments: [payment('p', '2026-02-10', 140000)],
    })]}
      asOf="2026-03-10" direction="lent" />)
    const chart = screen.getByRole('group', { name: 'Monthly principal and interest repayment chart' })
    expect(within(chart).getByLabelText('Amount in Indian rupees')).toHaveTextContent('₹1.4L')
  })
})
