import { deleteDB } from 'idb'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { DATABASE_NAME, ledgerRepository } from './lib/db'
import { exampleInput } from './test/fixtures'
import { todayLocal } from './lib/ledger'

beforeEach(async () => { await deleteDB(DATABASE_NAME) })
afterEach(async () => { await deleteDB(DATABASE_NAME) })

async function openForm() {
  const user = userEvent.setup()
  await screen.findByText('A fresh start for your finances')
  await user.click(screen.getByRole('button', { name: 'Add transaction' }))
  await user.type(screen.getByLabelText('Amount (INR)'), '125.50')
  await user.type(screen.getByLabelText('Description'), 'Groceries')
  await user.selectOptions(screen.getByRole('combobox', { name: 'Category (optional)' }), 'Food & groceries')
  return user
}

describe('ledger interface', () => {
  it('orders the sections as requested and labels the ledger Transactions', async () => {
    render(<App />)
    const navigation = await screen.findByRole('navigation', { name: 'Ledger sections' })
    expect(within(navigation).getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Monthly Outlook', 'SIP', 'CC', 'Chits', 'Loans', 'P2P', 'Insurance', 'Transactions',
    ])
  })

  it('keeps an accessible icon-only reload beside every main heading', async () => {
    const user = userEvent.setup()
    render(<App />)
    const pages = [
      ['Transactions', 'Reload ledger'],
      ['Monthly Outlook', 'Reload outlook'],
      ['P2P', 'Reload loans'],
      ['Credit Cards', 'Reload cards'],
      ['SIP', 'Reload SIP'],
      ['Chits', 'Reload chits'],
      ['Insurance', 'Reload insurance'],
      ['Loans', 'Reload home loan'],
    ]
    for (const [page, label] of pages) {
      await user.click(screen.getByRole('button', { name: page }))
      const reload = screen.getByRole('button', { name: label })
      expect(reload).toHaveAttribute('title', label)
      expect(reload.textContent).toBe('')
      expect(reload.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
      expect(reload.parentElement).toHaveClass('page-heading')
      expect(within(reload.parentElement!).getByRole('heading')).toBeInTheDocument()
      if (page === 'Insurance') {
        expect(screen.getAllByRole('region', { name: 'Reminders' })).toHaveLength(1)
      } else {
        expect(screen.queryByRole('region', { name: 'Reminders' })).not.toBeInTheDocument()
      }
      await waitFor(() => expect(reload).toBeEnabled())
      await user.click(reload)
      await waitFor(() => expect(reload).toBeEnabled())
    }
  })

  it('saves Other when the optional category is left untouched', async () => {
    render(<App />)
    await screen.findByText('A fresh start for your finances')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Add transaction' }))
    const category = screen.getByRole('combobox', { name: 'Category (optional)' })
    expect(category).toHaveValue('Other')
    expect(category).not.toBeRequired()
    await user.type(screen.getByLabelText('Amount (INR)'), '10.00')
    await user.type(screen.getByLabelText('Description'), 'Uncategorized purchase')
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    await screen.findByText('Transaction saved to this browser.')
    expect((await ledgerRepository.list())[0].category).toBe('Other')
  })

  it('switches directly from Salary to another category when editing', async () => {
    await ledgerRepository.add({ ...exampleInput, category: 'Salary', transaction_date: todayLocal() })
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit Groceries' }))
    const category = screen.getByRole('combobox', { name: 'Category (optional)' })
    expect(category).toHaveValue('Salary')
    await user.selectOptions(category, 'Transport')
    await user.selectOptions(category, 'Other')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Transaction saved to this browser.')
    expect((await ledgerRepository.list())[0].category).toBe('Other')
  })

  it('preserves an existing custom category when editing without changing it', async () => {
    await ledgerRepository.add({ ...exampleInput, category: 'My custom category', transaction_date: todayLocal() })
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit Groceries' }))
    expect(screen.getByRole('combobox', { name: 'Category (optional)' })).toHaveValue('My custom category')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Transaction saved to this browser.')
    expect((await ledgerRepository.list())[0].category).toBe('My custom category')
  })

  it('creates, reloads, edits, and confirms deletion using real IndexedDB', async () => {
    const firstRender = render(<App />)
    const user = await openForm()
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    await screen.findByText('Transaction saved to this browser.')
    expect(await ledgerRepository.list()).toHaveLength(1)
    firstRender.unmount()

    render(<App />)
    await screen.findByRole('button', { name: 'Edit Groceries' })
    expect(screen.getByText('-\u20b9125.50')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Edit Groceries' }))
    await user.clear(screen.getByLabelText('Amount (INR)'))
    await user.type(screen.getByLabelText('Amount (INR)'), '100.01')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.getByText('-\u20b9100.01')).toBeInTheDocument())
    expect((await ledgerRepository.list())[0].amount_paise).toBe(10001)

    await user.click(screen.getByRole('button', { name: 'Delete Groceries' }))
    const confirmation = screen.getByRole('dialog', { name: 'Delete this transaction?' })
    await user.click(within(confirmation).getByRole('button', { name: 'Keep transaction' }))
    expect(await ledgerRepository.list()).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Delete Groceries' }))
    await user.click(screen.getByRole('button', { name: 'Delete permanently' }))
    await screen.findByText('Transaction deleted from this browser.')
    expect(await ledgerRepository.list()).toEqual([])
  })

  it('validates amount input and preserves the form on a storage failure', async () => {
    render(<App />)
    const user = await openForm()
    await user.clear(screen.getByLabelText('Amount (INR)'))
    await user.type(screen.getByLabelText('Amount (INR)'), '1.001')
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Not saved')
    expect(await ledgerRepository.list()).toEqual([])
    await user.clear(screen.getByLabelText('Amount (INR)'))
    await user.type(screen.getByLabelText('Amount (INR)'), '1.01')
    vi.spyOn(ledgerRepository, 'add').mockRejectedValueOnce(new DOMException('Storage quota exceeded', 'QuotaExceededError'))
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Storage quota exceeded')
    expect(screen.getByLabelText('Description')).toHaveValue('Groceries')
    expect(screen.queryByText('Transaction saved to this browser.')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    await screen.findByText('Transaction saved to this browser.')
    expect(await ledgerRepository.list()).toHaveLength(1)
  })

  it('reports load failures, blocks entry, and supports retry', async () => {
    vi.spyOn(ledgerRepository, 'list').mockRejectedValueOnce(new Error('IndexedDB is unavailable'))
    render(<App />)
    expect(await screen.findByRole('alert')).toHaveTextContent('IndexedDB is unavailable')
    expect(screen.getByRole('button', { name: 'Add transaction' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Retry loading' }))
    await screen.findByText('A fresh start for your finances')
    expect(screen.getByRole('button', { name: 'Add transaction' })).toBeEnabled()
  })

  it('reports failed deletion without removing the record', async () => {
    await ledgerRepository.add({ ...exampleInput, transaction_date: todayLocal() })
    vi.spyOn(ledgerRepository, 'remove').mockRejectedValueOnce(new Error('Device storage error'))
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Groceries' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete permanently' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Not deleted')
    expect(await ledgerRepository.list()).toHaveLength(1)
  })

  it('shows transaction records and filters without an overview or summary totals', async () => {
    await ledgerRepository.add({ ...exampleInput, transaction_date: todayLocal() })
    await ledgerRepository.add({ ...exampleInput, description: 'Salary', type: 'income', category: 'Salary', amount_paise: 1000000, transaction_date: todayLocal() })
    render(<App />)
    await screen.findByRole('button', { name: 'Edit Salary' })
    expect(screen.getByRole('heading', { name: 'Transactions' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Overview' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Ledger totals' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Summary month')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add transaction' })).toBeEnabled()
    expect(screen.queryByRole('combobox', { name: 'Filter by type' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Filter transactions' }))
    await userEvent.selectOptions(screen.getByLabelText('Filter by type'), 'expense')
    expect(screen.queryByRole('button', { name: 'Edit Salary' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit Groceries' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(screen.getByRole('button', { name: 'Edit Salary' })).toBeInTheDocument()
  })

  it('opens optional inclusive month-range filters from the icon and preserves them when collapsed', async () => {
    await ledgerRepository.add({ ...exampleInput, description: 'August', transaction_date: '2026-08-31' })
    await ledgerRepository.add({ ...exampleInput, description: 'September', transaction_date: '2026-09-01' })
    await ledgerRepository.add({ ...exampleInput, description: 'October', transaction_date: '2026-10-31' })
    render(<App />)
    await screen.findByRole('button', { name: 'Edit August' })
    const toggle = screen.getByRole('button', { name: 'Filter transactions' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('textbox', { name: 'Start month (optional)' })).not.toBeInTheDocument()
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    fireEvent.change(screen.getByLabelText('Start month (optional)'), { target: { value: '2026-09' } })
    expect(screen.queryByRole('button', { name: 'Edit August' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit October' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('End month (optional)'), { target: { value: '2026-09' } })
    expect(screen.getByRole('button', { name: 'Edit September' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit October' })).not.toBeInTheDocument()
    await userEvent.click(toggle)
    expect(screen.queryByRole('combobox', { name: 'Filter by category' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit September' })).toBeInTheDocument()
    await userEvent.click(toggle)
    fireEvent.change(screen.getByLabelText('Start month (optional)'), { target: { value: '' } })
    expect(screen.getByRole('button', { name: 'Edit August' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Start month (optional)'), { target: { value: '2026-10' } })
    expect(screen.getByRole('alert')).toHaveTextContent('End month must be on or after start month')
    await userEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit August' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit October' })).toBeInTheDocument()
  })

  it('continues saving when offline and explains PWA reopening behavior', async () => {
    render(<App />)
    const user = await openForm()
    const onlineGetter = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    expect(screen.getByText(/This page and its saved records remain available/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    await screen.findByText('Transaction saved to this browser.')
    expect(await ledgerRepository.list()).toHaveLength(1)
    onlineGetter.mockRestore()
  })

  it('resets transaction filters on refresh without deleting records and protects open drafts', async () => {
    await ledgerRepository.add({ ...exampleInput, description: 'Salary', type: 'income', category: 'Salary' })
    await ledgerRepository.add(exampleInput)
    render(<App />)
    const user = userEvent.setup()
    await screen.findByRole('button', { name: 'Edit Groceries' })
    await user.click(screen.getByRole('button', { name: 'Filter transactions' }))
    await user.selectOptions(screen.getByLabelText('Filter by type'), 'expense')
    expect(screen.queryByRole('button', { name: 'Edit Salary' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reload ledger' }))
    await screen.findByRole('button', { name: 'Edit Salary' })
    expect(screen.getByRole('button', { name: 'Filter transactions' })).toHaveAttribute('aria-expanded', 'false')
    await user.click(screen.getByRole('button', { name: 'Filter transactions' }))
    expect(screen.getByLabelText('Filter by type')).toHaveValue('')
    expect(await ledgerRepository.list()).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: 'Add transaction' }))
    await user.type(screen.getByLabelText('Description'), 'Unsaved draft')
    expect(screen.getByRole('button', { name: 'Reload ledger' })).toBeDisabled()
    expect(screen.getByLabelText('Description')).toHaveValue('Unsaved draft')
  })

  it('restores P2P filters and loan-type selection to their initial views on refresh', async () => {
    render(<App />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'P2P' }))
    await screen.findByLabelText('Filter loan direction')
    await user.selectOptions(screen.getByLabelText('Filter loan direction'), 'borrowed')
    fireEvent.change(screen.getByLabelText('Calculate loans as of'), { target: { value: '2025-01-01' } })
    await user.click(screen.getByRole('button', { name: 'Projections' }))
    await user.click(screen.getByRole('button', { name: 'Reload loans' }))
    await screen.findByLabelText('Filter loan direction')
    expect(screen.getByLabelText('Filter loan direction')).toHaveValue('')
    expect(screen.getByLabelText('Calculate loans as of')).toHaveValue(todayLocal())

    await user.click(within(screen.getByRole('navigation', { name: 'Ledger sections' })).getByRole('button', { name: 'Loans' }))
    await user.click(screen.getByRole('button', { name: /^Personal loan$/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reload personal loan' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Reload personal loan' }))
    expect(screen.getByRole('button', { name: /^Home loan$/ })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reload home loan' })).toBeEnabled())
  })
})
