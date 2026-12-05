import { deleteDB } from 'idb'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MonthlyOutlook } from './MonthlyOutlook'
import { DATABASE_NAME, cardRepository, chitRepository, equitySipRepository, homeLoanRepository, personalLoanRepository, insuranceRepository, ledgerRepository, loanRepository } from '../../lib/db'
import { homeLoanInput } from '../../test/homeLoanFixtures'
import { insuranceInput } from '../../test/insuranceFixtures'
import { chitInput } from '../../test/chitFixtures'
import { exampleLoanInput } from '../../test/loanFixtures'
import { exampleInput } from '../../test/fixtures'
import { exampleTransaction } from '../../test/fixtures'

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-25T12:00:00Z'))
  await deleteDB(DATABASE_NAME)
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await deleteDB(DATABASE_NAME)
})

describe('next month outlook', () => {
  it('toggles trends, follows the selected month and refreshes recorded outflow', async () => {
    const user = userEvent.setup()
    const view = render(<MonthlyOutlook />)
    await screen.findByRole('region', { name: 'Monthly projection totals' })
    expect(screen.getByText('Net outflow = expenses + investments - inflow')).toBeInTheDocument()
    let toggle = screen.getByRole('button', { name: 'Trends' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('region', { name: 'Monthly outflow trends' })).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Outlook month'), '2026-10')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.queryByRole('combobox', { name: 'Outlook month' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Monthly projection totals' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Selected month breakdown' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'October 2026' })).toBeVisible()
    let chart = screen.getByRole('region', { name: 'Monthly outflow trends' })
    expect(within(chart).getAllByRole('img')).toHaveLength(12)
    expect(within(chart).getByRole('img', { name: /^Apr 26:/ })).toBeInTheDocument()
    expect(within(chart).getByRole('img', { name: /^Mar 27:/ })).toBeInTheDocument()
    await ledgerRepository.add({ ...exampleInput, transaction_date: '2026-09-01', amount_paise: 60000 })
    view.unmount()
    render(<MonthlyOutlook />)
    toggle = screen.getByRole('button', { name: 'Trends' })
    await screen.findByRole('region', { name: 'Monthly projection totals' })
    expect(screen.getByLabelText('Outlook month')).toHaveValue('2026-11')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.selectOptions(screen.getByLabelText('Outlook month'), '2026-10')
    await user.click(toggle)
    chart = screen.getByRole('region', { name: 'Monthly outflow trends' })
    expect(within(chart).getByRole('img', { name: 'Sept 26: Total ₹600, Expenses ₹600, Investments ₹0' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'October 2026' }))
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('region', { name: 'Monthly outflow trends' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Monthly projection totals' })).toBeVisible()
    expect(screen.getByRole('region', { name: 'Selected month breakdown' })).toBeVisible()
    expect(screen.getByLabelText('Outlook month')).toHaveValue('2026-10')
    await user.selectOptions(screen.getByLabelText('Outlook month'), '2026-11')
    await user.click(toggle)
    chart = screen.getByRole('region', { name: 'Monthly outflow trends' })
    expect(within(chart).queryByRole('img', { name: /^Apr 26:/ })).not.toBeInTheDocument()
    expect(within(chart).getByRole('img', { name: /^Apr 27:/ })).toBeInTheDocument()
    await user.click(toggle)
    expect(screen.queryByRole('region', { name: 'Monthly outflow trends' })).not.toBeInTheDocument()
  })
  it('sums outflow, investments, expenses and inflow without historical double counting', async () => {
    await homeLoanRepository.save(homeLoanInput({ annual_rate_bps: 0 }))
    await personalLoanRepository.save(homeLoanInput({ name: 'Personal bank', annual_rate_bps: 0, emi_paise: 500000 }))
    await insuranceRepository.save(insuranceInput({ annual_premium_paise: 4800000 }))
    await equitySipRepository.savePortfolio({
      current_value_paise: null, valuation_date: null, schedule_end_month: null,
      funds: [{ id: 'fund', name: 'Index', monthly_amount_paise: 200000 }],
    })
    await chitRepository.save(chitInput({ monthly_amount_paise: 300000 }))
    await loanRepository.save(exampleLoanInput({
      direction: 'borrowed', annual_rate_bps: 0, principal_paise: 1000000,
      commitments: [{ id: 'commitment', date: '2026-11-17', amount_paise: 1000000 }],
      payments: [{ id: 'paid', date: '2026-10-20', amount_paise: 100000 }],
    }))
    await loanRepository.save(exampleLoanInput({
      direction: 'lent', commitments: [{ id: 'inflow', date: '2026-11-17', amount_paise: 9000000 }],
    }))
    const card = await cardRepository.addCard('Everyday')
    await cardRepository.savePayment({ cardId: card.id, month: '2026-09', date: '2026-09-01', amount_paise: 600000 })
    await cardRepository.savePayment({ cardId: card.id, month: '2026-10', date: '2026-10-01', amount_paise: 1000000 })
    await ledgerRepository.add({ ...exampleInput, type: 'expense', transaction_date: '2026-09-01', amount_paise: 60000 })
    await ledgerRepository.add({ ...exampleInput, type: 'income', category: 'Rent', description: 'Monthly rent',
      transaction_date: '2026-10-10', recurrence_end_date: '2027-01-10', amount_paise: 3000000 })
    render(<MonthlyOutlook />)
    const totals = await screen.findByRole('region', { name: 'Monthly projection totals' })
    await userEvent.selectOptions(screen.getByLabelText('Outlook month'), '2026-11')
    expect(screen.getByRole('combobox', { name: 'Outlook month' })).toHaveValue('2026-11')
    expect(screen.queryByRole('heading', { name: 'November 2026' })).not.toBeInTheDocument()
    expect(within(totals).getAllByRole('article')).toHaveLength(4)
    expect(within(totals).getByText('Expenses').parentElement).toHaveTextContent('₹71,100')
    expect(within(totals).getByText('Investments').parentElement).toHaveTextContent('₹14,000')
    expect(within(totals).getByText('Inflow', { exact: false }).closest('article')).toHaveTextContent('₹30,000')
    expect(within(totals).getByRole('img', { name: 'Projected inflow' })).toBeInTheDocument()
    expect(within(totals).getByRole('article', { name: 'Net outflow' })).toHaveTextContent('₹55,100')
    expect(within(totals).getByRole('img', { name: 'Projected net outflow' })).toBeInTheDocument()
    const breakdown = screen.getByRole('table')
    for (const [label, amount] of [
      ['Lending', '₹9,000'], ['Credit cards', '₹8,000'],
      ['Investments', '₹2,000'], ['Chits', '₹3,000'], ['Home loan', '₹10,000'],
      ['Personal loan', '₹5,000'], ['Insurance', '₹48,000'], ['Expenses', '₹100'],
      ['Inflow', '₹30,000'],
    ]) {
      expect(within(breakdown).getByRole('row', { name: new RegExp(`^${label} `) })).toHaveTextContent(amount)
      expect(within(breakdown).getByRole('row', { name: new RegExp(`^${label} `) }).querySelector('.outlook-unpaid') !== null)
        .toBe(label !== 'Expenses' && label !== 'Inflow')
    }
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument()
    expect(screen.queryByText(/average of|Consumed expenses are|Future SIP/)).not.toBeInTheDocument()
  })

  it('highlights only the unpaid remainder and clears highlights for paid and historical amounts', async () => {
    await equitySipRepository.savePortfolio({
      current_value_paise: null, valuation_date: null, schedule_end_month: null,
      funds: [{ id: 'fund', name: 'Index', monthly_amount_paise: 200000 }],
    })
    const payment = exampleTransaction({
      type: 'investment', equity_contribution_id: 'contribution', amount_paise: 100000,
    })
    const ledger = vi.spyOn(ledgerRepository, 'list').mockResolvedValue([payment])
    const user = userEvent.setup()
    const view = render(<MonthlyOutlook />)
    await screen.findByRole('region', { name: 'Monthly projection totals' })
    await user.selectOptions(screen.getByLabelText('Outlook month'), '2026-10')
    let sip = screen.getByRole('row', { name: /^Investments / })
    expect(sip.querySelector('.outlook-unpaid')).toHaveTextContent('₹2,000')
    expect(within(sip).getByText('₹1,000 unpaid')).toBeVisible()
    expect(screen.getByRole('row', { name: /^Expenses / }).querySelector('.outlook-unpaid')).toBeNull()

    ledger.mockResolvedValue([{ ...payment, amount_paise: 200000 }])
    view.unmount()
    render(<MonthlyOutlook />)
    await screen.findByRole('region', { name: 'Monthly projection totals' })
    await user.selectOptions(screen.getByLabelText('Outlook month'), '2026-10')
    sip = screen.getByRole('row', { name: /^Investments / })
    expect(sip).toHaveTextContent('₹2,000')
    expect(sip.querySelector('.outlook-unpaid')).toBeNull()

    await user.selectOptions(screen.getByLabelText('Outlook month'), '2026-09')
    expect(screen.getByRole('table').querySelector('.outlook-unpaid')).toBeNull()
  })

  it('refreshes across a year boundary and surfaces failures with a working retry', async () => {
    vi.setSystemTime(new Date('2026-12-25T12:00:00Z'))
    vi.spyOn(personalLoanRepository, 'get').mockRejectedValueOnce(new Error('Storage unavailable'))
    const user = userEvent.setup()
    const view = render(<MonthlyOutlook />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Storage unavailable')
    expect(screen.queryByRole('region', { name: 'Monthly projection totals' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry loading' }))
    await screen.findByRole('region', { name: 'Monthly projection totals' })
    expect(screen.getByLabelText('Outlook month')).toHaveValue('2027-01')
    await user.selectOptions(screen.getByLabelText('Outlook month'), '2027-03')
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'))
    view.unmount()
    render(<MonthlyOutlook />)
    await screen.findByRole('region', { name: 'Monthly projection totals' })
    expect(screen.getByLabelText('Outlook month')).toHaveValue('2027-01')
  })

  it('shows upcoming insurance renewals through 60 days ahead', async () => {
    await insuranceRepository.save(insuranceInput({ first_due_date: '2026-12-20', annual_premium_paise: 2500000 }))
    render(<MonthlyOutlook />)
    const reminders = await screen.findByRole('region', { name: 'Insurance renewals due within 60 days' })
    expect(screen.getByLabelText('Outlook month')).toHaveValue('2026-11')
    expect(within(reminders).getByText('Car insurance')).toBeInTheDocument()
    expect(reminders).toHaveTextContent('20 Dec 2026 · 56 days')
    expect(reminders).toHaveTextContent('₹25,000')
  })
})
