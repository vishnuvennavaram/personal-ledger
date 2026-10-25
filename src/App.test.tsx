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
    expect(screen.getAllByText('-\u20b9125.50')).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: 'Edit Groceries' }))
    await user.clear(screen.getByLabelText('Amount (INR)'))
    await user.type(screen.getByLabelText('Amount (INR)'), '100.01')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.getAllByText('-\u20b9100.01')).toHaveLength(2))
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

  it('filters history without changing summary totals', async () => {
    await ledgerRepository.add({ ...exampleInput, transaction_date: todayLocal() })
    await ledgerRepository.add({ ...exampleInput, description: 'Salary', type: 'income', category: 'Salary', amount_paise: 1000000, transaction_date: todayLocal() })
    render(<App />)
    await screen.findByRole('button', { name: 'Edit Salary' })
    const summary = screen.getByRole('region', { name: 'Ledger totals' })
    expect(summary).toHaveTextContent('\u20b99,874.50')
    await userEvent.selectOptions(screen.getByLabelText('Filter by type'), 'expense')
    expect(screen.queryByRole('button', { name: 'Edit Salary' })).not.toBeInTheDocument()
    expect(summary).toHaveTextContent('\u20b99,874.50')
    await userEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(screen.getByRole('button', { name: 'Edit Salary' })).toBeInTheDocument()
  })

  it('continues saving when offline while explaining offline reopening limits', async () => {
    render(<App />)
    const user = await openForm()
    const onlineGetter = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    expect(screen.getByText(/You appear offline/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    await screen.findByText('Transaction saved to this browser.')
    expect(await ledgerRepository.list()).toHaveLength(1)
    onlineGetter.mockRestore()
  })
})
