import { deleteDB } from 'idb'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import { ChitWorkspace } from './ChitWorkspace'
import { chitRepository, DATABASE_NAME, ledgerRepository } from '../../lib/db'
import { chitInput } from '../../test/chitFixtures'

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-25T12:00:00Z'))
  await deleteDB(DATABASE_NAME)
})
afterEach(async () => {
  vi.useRealTimers()
  await deleteDB(DATABASE_NAME)
})

describe('Chits workspace', () => {
  it('shows net payout forecasts by completion month without posting income', async () => {
    await chitRepository.save(chitInput({
      name: 'October maturity', end_month: '2026-10', expected_payout_paise: 5000000, expected_charges_paise: 200000,
    }))
    await chitRepository.save(chitInput({ name: 'December maturity', end_month: '2026-12', expected_payout_paise: 1000000 }))
    await chitRepository.save(chitInput({ name: 'Second December', end_month: '2026-12', expected_payout_paise: 2000000 }))
    await chitRepository.save(chitInput({ name: 'January maturity', end_month: '2027-01', expected_payout_paise: 2000000 }))
    render(<ChitWorkspace onTransactionsChanged={() => {}} />)
    const forecast = await screen.findByRole('region', { name: 'Upcoming chit payouts' })
    expect(forecast).toHaveTextContent('Oct 2026 - ₹48K')
    expect(forecast).toHaveTextContent('Dec 2026 - ₹10K')
    expect(within(forecast).getByRole('heading', { name: /Dec 2026 - ₹10K \(December maturity\)\s*\+ ₹20K \(Second December\)/ })).toBeInTheDocument()
    expect(within(forecast).queryByRole('list')).not.toBeInTheDocument()
    expect(forecast).not.toHaveTextContent('Income requires approved closure')
    expect(forecast).not.toHaveTextContent('January maturity')
    const october = screen.getByRole('region', { name: 'October maturity' })
    expect(october).toHaveTextContent('₹50K')
    expect(october).toHaveTextContent('3/3 installments')
    expect(within(october).getByRole('button', { name: 'Edit chit' }).querySelector('svg')).toBeInTheDocument()
    expect(within(october).getByRole('button', { name: 'Close chit' }).querySelector('svg')).toBeInTheDocument()
    expect((await ledgerRepository.list()).every((entry) => entry.type === 'investment')).toBe(true)
  })

  it.each(['2026-10-03', '2026-10-05', '2026-10-06'])('shows the correct payment month on %s', async (date) => {
    vi.setSystemTime(new Date(`${date}T12:00:00Z`))
    await chitRepository.save(chitInput({
      overrides: [{ month: '2026-10', amount_paise: 900000 }, { month: '2026-11', amount_paise: 800000 }],
    }))
    render(<ChitWorkspace onTransactionsChanged={() => {}} />)
    const summary = await screen.findByRole('region', { name: 'Monthly chit payments' })
    expect(summary).toHaveTextContent(date.endsWith('06') ? 'Nov - Amount to pay: ₹8K' : 'Oct - Amount to pay: ₹9K')
    expect(within(summary).getByText(date.endsWith('06') ? '₹8K' : '₹9K').tagName).toBe('STRONG')
    expect(screen.getByRole('region', { name: 'Family chit' })).toHaveTextContent(
      date.endsWith('06') ? '3/5 installments' : '2/5 installments',
    )
  })

  it('creates multiple chits, edits EMI amounts without payout fields, and projects investments', async () => {
    await chitRepository.save(chitInput({ name: 'Later chit', start_month: '2026-11', monthly_amount_paise: 500000 }))
    render(<App />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Chits' }))
    await user.click(await screen.findByRole('button', { name: 'Add chit' }))
    await user.type(screen.getByLabelText('Chit name'), 'My chit')
    fireEvent.change(screen.getByLabelText('Number of months'), { target: { value: '4' } })
    fireEvent.change(screen.getByLabelText('Month / year 1'), { target: { value: '2026-09' } })
    expect(screen.getByLabelText('Month / year 4')).toHaveValue('2026-12')
    expect(screen.getByLabelText('Month / year 2')).toHaveAttribute('readonly')
    for (const [index, amount] of ['10000', '9000', '10000', '10000'].entries()) {
      await user.type(screen.getByLabelText(`EMI ${index + 1} (INR)`), amount)
    }
    expect(screen.queryByText('Received payouts')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add received payout' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save chit' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Confirm the automatic chit')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Save chit' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const summary = screen.getByRole('region', { name: 'Monthly chit payments' })
    expect(summary).toHaveTextContent('Nov - Amount to pay: ₹15K')
    expect(within(summary).queryByRole('textbox')).not.toBeInTheDocument()
    expect(within(summary).queryByRole('table')).not.toBeInTheDocument()
    const myChit = screen.getByRole('region', { name: 'My chit' })
    expect(within(myChit).getByRole('button', { name: 'Close chit' })).toBeEnabled()
    const records = await ledgerRepository.list()
    expect(records).toHaveLength(2)
    expect(records.every((entry) => entry.type === 'investment')).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Transactions' }))
    await screen.findAllByText('My chit installment (assumed paid)')
    expect(screen.getAllByText('Manage in Chits').length).toBeGreaterThan(0)
    expect(screen.queryByRole('region', { name: 'Ledger totals' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Monthly Outlook' }))
    await user.selectOptions(await screen.findByLabelText('Outlook month'), '2026-11')
    const table = await screen.findByRole('table')
    expect(within(table).getByRole('columnheader', { name: 'Amount' })).toBeInTheDocument()
    const november = within(table).getByRole('row', { name: /^Chits/ })
    expect(within(november).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      'Investment', '₹15,000.00 (₹15,000.00 unpaid)',
    ])

    await user.click(screen.getByRole('button', { name: 'Chits' }))
    await screen.findByRole('region', { name: 'My chit' })
    await user.click(within(screen.getByRole('region', { name: 'My chit' })).getByRole('button', { name: 'Edit chit' }))
    expect(screen.getByLabelText('EMI 2 (INR)')).toHaveValue('9,000.00')
    await user.clear(screen.getByLabelText('EMI 2 (INR)'))
    await user.type(screen.getByLabelText('EMI 2 (INR)'), '10000')
    expect(screen.queryByText('Received payouts')).not.toBeInTheDocument()
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Save chit' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('region', { name: 'Monthly chit payments' })).toHaveTextContent('₹15K')
    expect((await chitRepository.list()).find((chit) => chit.name === 'My chit')?.payouts).toEqual([])
  })

  it('requires approval to close, preserves failed closure drafts, and leaves only payout income', async () => {
    await chitRepository.save(chitInput({
      end_month: '2026-09', payouts: [{ id: 'payout', date: '2026-09-15', amount_paise: 5000000 }],
    }))
    const user = userEvent.setup()
    render(<App />)
    await user.click(screen.getByRole('button', { name: 'Chits' }))
    await user.click(await screen.findByRole('button', { name: 'Close chit' }))
    expect(screen.getByLabelText('Gross payout before charges (INR)')).toHaveValue('50,000.00')
    await user.clear(screen.getByLabelText('Charges taken at closure (INR)'))
    await user.type(screen.getByLabelText('Charges taken at closure (INR)'), '2000')
    await user.click(screen.getByRole('button', { name: 'Approve and close chit' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Approve the payout')
    await user.click(screen.getByRole('checkbox'))
    vi.spyOn(chitRepository, 'close').mockRejectedValueOnce(new Error('Storage unavailable'))
    await user.click(screen.getByRole('button', { name: 'Approve and close chit' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Storage unavailable')
    expect(screen.getByLabelText('Gross payout before charges (INR)')).toHaveValue('50,000.00')
    expect(screen.getByLabelText('Charges taken at closure (INR)')).toHaveValue('2,000')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await chitRepository.list()).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Close chit' }))
    await user.clear(screen.getByLabelText('Charges taken at closure (INR)'))
    await user.type(screen.getByLabelText('Charges taken at closure (INR)'), '2000')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Approve and close chit' }))
    await screen.findByText('Chit closed. Payout income saved; chit details and investment history permanently removed.')
    expect(await chitRepository.list()).toEqual([])
    expect(await ledgerRepository.list()).toMatchObject([{ type: 'income', amount_paise: 4800000 }])
    await user.click(screen.getByRole('button', { name: 'Transactions' }))
    const payout = (await screen.findByText(/Family chit final payout/)).closest('li')!
    expect(payout.querySelector('.transaction-value > span')).toHaveTextContent('Chit payout')
    expect(screen.queryByText('Manage in Chits')).not.toBeInTheDocument()
  })

  it('retries load errors and retains entered data when saving fails', async () => {
    vi.spyOn(chitRepository, 'list').mockRejectedValueOnce(new Error('Storage unavailable'))
    const user = userEvent.setup()
    render(<ChitWorkspace onTransactionsChanged={() => {}} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Storage unavailable')
    await user.click(screen.getByRole('button', { name: 'Reload chits' }))
    await user.click(await screen.findByRole('button', { name: 'Add chit' }))
    await user.type(screen.getByLabelText('Chit name'), 'Retry chit')
    fireEvent.change(screen.getByLabelText('Number of months'), { target: { value: '1' } })
    await user.type(screen.getByLabelText('EMI 1 (INR)'), '1000')
    await user.click(screen.getByRole('checkbox'))
    vi.spyOn(chitRepository, 'save').mockRejectedValueOnce(new Error('Storage quota exceeded'))
    await user.click(screen.getByRole('button', { name: 'Save chit' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Storage quota exceeded')
    expect(screen.getByLabelText('Chit name')).toHaveValue('Retry chit')
    await user.click(screen.getByRole('button', { name: 'Save chit' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect((await chitRepository.list())[0].name).toBe('Retry chit')
  })

  it('shows introductory information only when About Chits is opened', async () => {
    const user = userEvent.setup()
    render(<ChitWorkspace onTransactionsChanged={() => {}} />)
    await screen.findByRole('button', { name: 'Add chit' })
    const info = screen.getByText('About Chits').closest('details')!
    expect(info.parentElement).toContainElement(screen.getByRole('heading', { name: 'Chits', level: 1 }))
    expect(info).not.toHaveAttribute('open')
    expect(within(info).getByText(/For help reading a chit image/)).not.toBeVisible()
    await user.click(screen.getByText('About Chits'))
    expect(info).toHaveAttribute('open')
    expect(within(info).getByText(/For help reading a chit image/)).toBeVisible()
  })

  it('requires explicit early-closure approval and removes future projections only after confirmation', async () => {
    await chitRepository.save(chitInput())
    const user = userEvent.setup()
    render(<App />)
    await user.click(screen.getByRole('button', { name: 'Chits' }))
    await user.click(await screen.findByRole('button', { name: 'Close chit' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Early closure')
    await user.type(screen.getByLabelText('Gross payout before charges (INR)'), '50000')
    await user.click(screen.getByRole('checkbox', { name: /I approve recording the net payout/ }))
    await user.click(screen.getByRole('button', { name: 'Approve and close chit' }))
    expect(screen.getAllByRole('alert').some((alert) => alert.textContent?.includes('Approve stopping remaining'))).toBe(true)
    expect(await chitRepository.list()).toHaveLength(1)
    await user.click(screen.getByRole('checkbox', { name: /I approve early closure/ }))
    await user.click(screen.getByRole('button', { name: 'Approve and close chit' }))
    await screen.findByText('Chit closed. Payout income saved; chit details and investment history permanently removed.')
    expect(await chitRepository.list()).toEqual([])
    expect(await ledgerRepository.list()).toMatchObject([{ type: 'income', amount_paise: 5000000 }])
    expect(screen.getByRole('region', { name: 'Monthly chit payments' })).toHaveTextContent('Nov - Amount to pay: ₹0')
  })

  it('imports chat-extracted rows for review and preserves the table after invalid imports', async () => {
    const user = userEvent.setup()
    render(<ChitWorkspace onTransactionsChanged={() => {}} />)
    await user.click(await screen.findByRole('button', { name: 'Add chit' }))
    await user.type(screen.getByLabelText('Chit name'), 'Imported chit')
    fireEvent.change(screen.getByLabelText('Number of months'), { target: { value: '2' } })
    await user.click(screen.getByText('Paste rows extracted in chat'))
    fireEvent.change(screen.getByLabelText('Extracted installment rows'), {
      target: { value: '2026-12 | 10000\n2027-01 | 9500.25' },
    })
    await user.click(screen.getByRole('button', { name: 'Fill table from pasted rows' }))
    expect(screen.getByLabelText('Month / year 2')).toHaveValue('2027-01')
    expect(screen.getByLabelText('EMI 2 (INR)')).toHaveValue('9,500.25')
    fireEvent.change(screen.getByLabelText('Extracted installment rows'), { target: { value: 'broken input' } })
    await user.click(screen.getByRole('button', { name: 'Fill table from pasted rows' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Not imported')
    expect(screen.getByLabelText('EMI 2 (INR)')).toHaveValue('9,500.25')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Save chit' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const saved = (await chitRepository.list())[0]
    expect(saved.overrides).toEqual([
      { month: '2026-12', amount_paise: 1000000 }, { month: '2027-01', amount_paise: 950025 },
    ])
    expect(await ledgerRepository.list()).toEqual([])
  })

    it('saves expected payout and charges, restores them on edit, and prefills an editable closure', async () => {
      const user = userEvent.setup()
      render(<ChitWorkspace onTransactionsChanged={() => {}} />)
      await user.click(await screen.findByRole('button', { name: 'Add chit' }))
      await user.type(screen.getByLabelText('Chit name'), 'Expected amounts')
      await user.type(screen.getByLabelText('Total expected payout before charges (INR)'), '50000')
      await user.clear(screen.getByLabelText('Expected charges (INR)'))
      await user.type(screen.getByLabelText('Expected charges (INR)'), '2000')
      fireEvent.change(screen.getByLabelText('Number of months'), { target: { value: '1' } })
      fireEvent.change(screen.getByLabelText('Month / year 1'), { target: { value: '2026-09' } })
      await user.type(screen.getByLabelText('EMI 1 (INR)'), '1000')
      await user.click(screen.getByRole('checkbox'))
      await user.click(screen.getByRole('button', { name: 'Save chit' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect((await chitRepository.list())[0]).toMatchObject({
        expected_payout_paise: 5000000, expected_charges_paise: 200000,
      })
      expect((await ledgerRepository.list()).every((entry) => entry.type === 'investment')).toBe(true)
      await user.click(screen.getByRole('button', { name: 'Edit chit' }))
      expect(screen.getByLabelText('Total expected payout before charges (INR)')).toHaveValue('50,000.00')
      expect(screen.getByLabelText('Expected charges (INR)')).toHaveValue('2,000.00')
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      await user.click(screen.getByRole('button', { name: 'Close chit' }))
      expect(screen.getByLabelText('Gross payout before charges (INR)')).toHaveValue('50,000.00')
      expect(screen.getByLabelText('Charges taken at closure (INR)')).toHaveValue('2,000.00')
      await user.clear(screen.getByLabelText('Charges taken at closure (INR)'))
      await user.type(screen.getByLabelText('Charges taken at closure (INR)'), '3000')
      await user.click(screen.getByRole('checkbox'))
      await user.click(screen.getByRole('button', { name: 'Approve and close chit' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(await ledgerRepository.list()).toMatchObject([{ type: 'income', amount_paise: 4700000 }])
    })
})
