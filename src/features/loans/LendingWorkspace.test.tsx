import { deleteDB } from 'idb'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import { LendingWorkspace } from './LendingWorkspace'
import { DATABASE_NAME, ledgerRepository, loanRepository } from '../../lib/db'
import { exampleLoanInput, payment } from '../../test/loanFixtures'
import { exampleInput } from '../../test/fixtures'

beforeEach(async () => { await deleteDB(DATABASE_NAME) })
afterEach(async () => { await deleteDB(DATABASE_NAME) })

async function openNewLoan() {
  const user = userEvent.setup()
  await screen.findByText('No loans yet. Start with an original loan, then add its repayment history.')
  await user.click(screen.getByRole('button', { name: 'Add loan' }))
  await user.type(screen.getByLabelText('Person / loan name'), 'Friend loan')
  await user.type(screen.getByLabelText('Original principal (whole INR)'), '50000')
  await user.type(screen.getByLabelText('Annual interest rate (%)'), '12')
  await user.clear(screen.getByLabelText('Original loan date'))
  await user.type(screen.getByLabelText('Original loan date'), '2026-01-10')
  return user
}

describe('personal lending workflow', () => {
  it('creates a loan, records a single-total repayment, and reloads its allocation', async () => {
    const first = render(<LendingWorkspace />)
    const user = await openNewLoan()
    await user.click(screen.getByRole('button', { name: 'Create loan' }))
    await screen.findByText('Loan history saved to this browser.')
    expect((await loanRepository.list())[0]).toMatchObject({ name: 'Friend loan', principal_paise: 5000000 })
    await user.click(screen.getByRole('button', { name: 'Record payment' }))
    await user.clear(screen.getByLabelText('Payment date'))
    await user.type(screen.getByLabelText('Payment date'), '2026-02-10')
    expect(screen.getByRole('status')).toHaveTextContent('50,500.00')
    await user.type(screen.getByLabelText('Total payment (whole INR)'), '10000')
    await user.click(screen.getByRole('button', { name: 'Save payment' }))
    await screen.findByText('Principal \u20b99,500.00 / interest \u20b9500.00')
    first.unmount()
    render(<LendingWorkspace />)
    await screen.findByText('Principal \u20b99,500.00 / interest \u20b9500.00')
    const loan = (await loanRepository.list())[0]
    expect(loan.payments).toHaveLength(1)
    expect(loan.payments[0].amount_paise).toBe(1000000)
  })

  it('shows an estimate for a commitment and separates overdue amounts from future projection', async () => {
    await loanRepository.save(exampleLoanInput({
      payments: [payment('p', '2026-02-10', 10000)],
      commitments: [payment('c', '2026-03-10', 12000)],
    }))
    render(<LendingWorkspace />)
    await screen.findByText('Overdue: \u20b92,000.00')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Add commitment' }))
    await user.clear(screen.getByLabelText('Due date'))
    await user.type(screen.getByLabelText('Due date'), '2026-12-10')
    expect(screen.getByRole('status')).toHaveTextContent('Estimated closing amount')
    await user.click(screen.getByRole('button', { name: 'Use closing amount' }))
    expect(screen.getByLabelText('Agreed total amount (whole INR)')).not.toHaveValue('')
    await user.click(screen.getByRole('button', { name: 'Save commitment' }))
    await screen.findByText('Loan history saved to this browser.')
    const cashFlow = screen.getByRole('region', { name: 'Repayment cash flow & interest returns' })
    expect(within(cashFlow).getAllByText('2026-12')).toHaveLength(2)
    expect(within(cashFlow).getByRole('columnheader', { name: 'Interest received' })).toBeInTheDocument()
    expect(screen.getByText('Overdue: \u20b92,000.00')).toBeInTheDocument()
  })

  it('retains the loan form on a failed save and allows a successful retry', async () => {
    render(<LendingWorkspace />)
    const user = await openNewLoan()
    vi.spyOn(loanRepository, 'save').mockRejectedValueOnce(new DOMException('Device quota reached', 'QuotaExceededError'))
    await user.click(screen.getByRole('button', { name: 'Create loan' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Device quota reached')
    expect(screen.getByLabelText('Person / loan name')).toHaveValue('Friend loan')
    expect(await loanRepository.list()).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Create loan' }))
    await screen.findByText('Loan history saved to this browser.')
    expect(await loanRepository.list()).toHaveLength(1)
  })

  it('blocks excessive or fractional repayments without removing existing history', async () => {
    await loanRepository.save(exampleLoanInput())
    render(<LendingWorkspace />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Record payment' }))
    await user.clear(screen.getByLabelText('Payment date'))
    await user.type(screen.getByLabelText('Payment date'), '2026-01-10')
    await user.type(screen.getByLabelText('Total payment (whole INR)'), '50001')
    await user.click(screen.getByRole('button', { name: 'Save payment' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('exceeds the closing amount')
    await user.clear(screen.getByLabelText('Total payment (whole INR)'))
    await user.type(screen.getByLabelText('Total payment (whole INR)'), '1.50')
    await user.click(screen.getByRole('button', { name: 'Save payment' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('whole-rupee')
    expect((await loanRepository.list())[0].payments).toEqual([])
  })

  it('confirms removal of payments and loans, recalculating remaining history', async () => {
    await loanRepository.save(exampleLoanInput({ payments: [payment('p', '2026-02-10', 10000)] }))
    render(<LendingWorkspace />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Remove payment on 2026-02-10' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect((await loanRepository.list())[0].payments).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Remove payment on 2026-02-10' }))
    await user.click(screen.getByRole('button', { name: 'Remove permanently' }))
    await waitFor(async () => expect((await loanRepository.list())[0].payments).toEqual([]))
    await user.click(screen.getByRole('button', { name: 'Delete loan' }))
    await user.click(screen.getByRole('button', { name: 'Remove permanently' }))
    await screen.findByText('No loans yet. Start with an original loan, then add its repayment history.')
    expect(await loanRepository.list()).toEqual([])
  })

  it('edits payment and commitment amounts without duplicating their records', async () => {
    await loanRepository.save(exampleLoanInput({
      payments: [payment('p', '2026-02-10', 10000)],
      commitments: [payment('c', '2026-12-10', 40000)],
    }))
    render(<LendingWorkspace />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit payment on 2026-02-10' }))
    await user.clear(screen.getByLabelText('Total payment (whole INR)'))
    await user.type(screen.getByLabelText('Total payment (whole INR)'), '20000')
    await user.click(screen.getByRole('button', { name: 'Save payment' }))
    await screen.findByText('Principal \u20b919,500.00 / interest \u20b9500.00')
    await user.click(screen.getByRole('button', { name: 'Edit commitment on 2026-12-10' }))
    await user.clear(screen.getByLabelText('Agreed total amount (whole INR)'))
    await user.type(screen.getByLabelText('Agreed total amount (whole INR)'), '35000')
    await user.click(screen.getByRole('button', { name: 'Save commitment' }))
    await screen.findByText('Loan history saved to this browser.')
    const loan = (await loanRepository.list())[0]
    expect(loan.payments).toEqual([payment('p', '2026-02-10', 20000)])
    expect(loan.commitments).toEqual([payment('c', '2026-12-10', 35000)])
    await user.click(screen.getByRole('button', { name: 'Remove commitment on 2026-12-10' }))
    await user.click(screen.getByRole('button', { name: 'Remove permanently' }))
    await waitFor(async () => expect((await loanRepository.list())[0].commitments).toEqual([]))
  })

  it('rejects a terms edit that would invalidate a previously recorded repayment', async () => {
    const original = await loanRepository.save(exampleLoanInput({ payments: [payment('p', '2026-02-10', 10000)] }))
    render(<LendingWorkspace />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit loan terms' }))
    await user.clear(screen.getByLabelText('Original principal (whole INR)'))
    await user.type(screen.getByLabelText('Original principal (whole INR)'), '1000')
    await user.click(screen.getByRole('button', { name: 'Save loan terms' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('exceeds the closing amount')
    expect(await loanRepository.list()).toEqual([original])
  })

  it('filters platform groups and directions with separate lent/borrowed principal', async () => {
    await loanRepository.save(exampleLoanInput({ name: 'Platform loan', platform: 'Platform A' }))
    await loanRepository.save(exampleLoanInput({ name: 'Borrowed loan', platform: 'Family', direction: 'borrowed' }))
    render(<LendingWorkspace />)
    await screen.findByRole('button', { name: /Platform loan/ })
    const totals = screen.getByRole('region', { name: 'Lending totals' })
    expect(within(totals).getAllByText('\u20b950,000.00')).toHaveLength(2)
    await userEvent.selectOptions(screen.getByLabelText('Filter loan direction'), 'borrowed')
    expect(screen.queryByRole('button', { name: /Platform loan/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Borrowed loan/ })).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Filter loan group'), 'Platform A')
    expect(screen.getByText('No matching loans. Change the filters.')).toBeInTheDocument()
  })

  it('shows load errors with retry instead of an empty success-shaped ledger', async () => {
    vi.spyOn(loanRepository, 'list').mockRejectedValueOnce(new Error('Cannot open storage'))
    render(<LendingWorkspace />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot open storage')
    expect(screen.getByRole('button', { name: 'Add loan' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Retry loans' }))
    await screen.findByText('No loans yet. Start with an original loan, then add its repayment history.')
  })

  it('keeps general transactions untouched when switching to the separate loan section', async () => {
    const record = await ledgerRepository.add(exampleInput)
    render(<App />)
    await screen.findByRole('button', { name: 'Add transaction' })
    await userEvent.click(screen.getByRole('button', { name: 'Lending & Borrowing' }))
    await screen.findByText('No loans yet. Start with an original loan, then add its repayment history.')
    await userEvent.click(screen.getByRole('button', { name: 'General transactions' }))
    expect(await ledgerRepository.list()).toEqual([record])
  })
})
