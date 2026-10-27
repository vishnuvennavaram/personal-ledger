import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { exampleTransaction } from '../../test/fixtures'
import type { Transaction } from '../../types/transaction'
import { TransactionHistory } from './TransactionHistory'

describe('transaction history rows', () => {
  it('downloads only supplied filtered rows as UTF-8 CSV and cleans up the URL', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:transactions')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toMatch(/^transactions-\d{4}-\d{2}-\d{2}\.csv$/)
      expect(this.href).toBe('blob:transactions')
    })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      const { rerender } = render(<TransactionHistory
        transactions={[exampleTransaction()]} totalCount={5}
        filters={{ startMonth: '', endMonth: '', type: 'expense', category: '' }}
        categories={[]} disabled={false}
        onFilter={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} onAdd={vi.fn()}
      />)
      fireEvent.click(screen.getByRole('button', { name: 'Export transactions as CSV' }))
      expect(confirm).toHaveBeenCalledWith('Download 1 filtered transaction as CSV?')
      expect(create).not.toHaveBeenCalled()
      expect(click).not.toHaveBeenCalled()
      confirm.mockReturnValue(true)
      fireEvent.click(screen.getByRole('button', { name: 'Export transactions as CSV' }))
      expect(click).toHaveBeenCalledOnce()
      const blob = create.mock.calls[0][0] as Blob
      expect(blob.type).toBe('text/csv;charset=utf-8')
      const text = await new Promise<string>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.readAsText(blob)
      })
      expect(text.split('\r\n')).toHaveLength(2)
      expect(text).toContain('125.50')
      await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:transactions'), { timeout: 2000 })
      expect(document.querySelector('a[download]')).toBeNull()

      create.mockImplementationOnce(() => { throw new Error('Download unavailable') })
      fireEvent.click(screen.getByRole('button', { name: 'Export transactions as CSV' }))
      expect(screen.getByRole('alert')).toHaveTextContent('Download unavailable')
      rerender(<TransactionHistory
        transactions={[]} totalCount={5}
        filters={{ startMonth: '', endMonth: '', type: '', category: '' }}
        categories={[]} disabled={false}
        onFilter={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} onAdd={vi.fn()}
      />)
      expect(screen.getByRole('button', { name: 'Export transactions as CSV' })).toBeDisabled()
    } finally {
      vi.restoreAllMocks()
    }
  })
  it.each<Partial<Transaction>>([
    { category: 'Insurance', insurance_policy_id: 'policy', insurance_payment_id: 'premium' },
    { category: 'Home Loan', home_loan_id: 'primary' },
    { category: 'Personal Loan', home_loan_id: 'personal' },
    { category: 'Credit Card', card_payment_id: 'payment' },
    { category: 'Food & groceries' },
    { category: 'SIP', type: 'investment', equity_contribution_id: 'contribution' },
    { category: 'Salary', type: 'income' },
  ])('shows category with date, a single amount, and keeps the type', (overrides) => {
    const transaction = exampleTransaction(overrides)
    render(<TransactionHistory
      transactions={[transaction]} totalCount={1}
      filters={{ startMonth: '', endMonth: '', type: '', category: '' }}
      categories={[transaction.category]} disabled={false}
      onFilter={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} onAdd={vi.fn()}
    />)

    const row = screen.getByRole('listitem')
    const value = row.querySelector('.transaction-value')
    expect(row.querySelector('.transaction-details h3')).toHaveTextContent(transaction.category)
    expect(row.querySelector('.transaction-details p')).toHaveTextContent(transaction.description)
    expect(row.querySelector('.transaction-details p')).toHaveTextContent('25 Oct 2026')
    expect(value?.querySelectorAll('span')).toHaveLength(0)
    expect(value?.querySelector('strong')).toHaveClass(transaction.type)
    expect(value?.querySelector('strong')).toHaveTextContent(
      transaction.type === 'income' ? '+₹125.50' : transaction.type === 'expense' ? '-₹125.50' : '₹125.50',
    )
  })

  it('hides edit and delete controls for income but keeps them for expenses', () => {
    const income = exampleTransaction({ id: 'income', type: 'income', category: 'Rent', description: 'Monthly rent' })
    const expense = exampleTransaction({ id: 'expense', type: 'expense', category: 'Food & groceries', description: 'Groceries' })
    render(<TransactionHistory
      transactions={[income, expense]} totalCount={2}
      filters={{ startMonth: '', endMonth: '', type: '', category: '' }}
      categories={['Rent', 'Food & groceries']} disabled={false}
      onFilter={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} onAdd={vi.fn()}
    />)

    const incomeRow = screen.getByRole('heading', { name: 'Rent' }).closest('li')!
    const expenseRow = screen.getByRole('heading', { name: 'Food & groceries' }).closest('li')!
    expect(incomeRow.querySelector('.transaction-actions')).toBeNull()
    expect(expenseRow.querySelector('.transaction-actions')).not.toBeNull()
  })
})
