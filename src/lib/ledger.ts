import type { Transaction, TransactionFilters, TransactionInput } from '../types/transaction'

export const suggestedCategories = [
  'Food & groceries', 'Transport', 'Shopping', 'Bills & utilities',
  'Health', 'Leisure', 'Salary', 'Freelance', 'Rent', 'Family transaction', 'Other',
]

export function todayLocal(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function isValidDate(value: string): boolean {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function validateInput(input: TransactionInput & { card_payment_id?: string }): TransactionInput & { card_payment_id?: string } {
  if (input.type !== 'income' && input.type !== 'expense' && input.type !== 'investment') {
    throw new Error('Choose income, expense, or investment.')
  }
  if (!Number.isSafeInteger(input.amount_paise) || input.amount_paise < 0
    || (input.amount_paise === 0 && !input.card_payment_id)) {
    throw new Error('Amount must be positive, except a linked credit-card payment may be zero.')
  }
  const description = input.description.trim()
  const category = input.category.trim() || 'Other'
  if (!description || description.length > 200) {
    throw new Error('Enter a description of 1 to 200 characters.')
  }
  if (category.length > 50) {
    throw new Error('Category must be no more than 50 characters.')
  }
  if (!isValidDate(input.transaction_date)) {
    throw new Error('Enter a valid transaction date (years 1000 to 9999).')
  }
  if (input.recurrence_end_date !== undefined && input.type !== 'income') {
    throw new Error('Monthly recurrence is only available for income transactions.')
  }
  if (input.recurrence_end_date !== undefined
    && (!isValidDate(input.recurrence_end_date) || input.recurrence_end_date < input.transaction_date)) {
    throw new Error('A monthly recurrence end date must be valid and on or after the income date.')
  }
  return { ...input, description, category }
}

export function sortTransactions(transactions: Transaction[]): Transaction[] {
  return [...transactions].sort((a, b) =>
    b.transaction_date.localeCompare(a.transaction_date)
    || b.created_at.localeCompare(a.created_at)
    || b.id.localeCompare(a.id))
}

export function filterTransactions(transactions: Transaction[], filters: TransactionFilters): Transaction[] {
  return sortTransactions(transactions.filter((transaction) =>
    (!filters.startMonth || transaction.transaction_date.slice(0, 7) >= filters.startMonth)
    && (!filters.endMonth || transaction.transaction_date.slice(0, 7) <= filters.endMonth)
    && (!filters.category || transaction.category === filters.category)
    && (!filters.type || transaction.type === filters.type)))
}

export function calculateSummary(transactions: Transaction[], month: string) {
  let balance = 0n
  let income = 0n
  let expenses = 0n
  for (const transaction of transactions) {
    const amount = BigInt(transaction.amount_paise)
    if (transaction.type === 'income') balance += amount
    else if (transaction.type === 'expense') balance -= amount
    if (transaction.transaction_date.startsWith(`${month}-`)) {
      if (transaction.type === 'income') income += amount
      else if (transaction.type === 'expense') expenses += amount
    }
  }
  return { balance, income, expenses }
}

export function formatDate(value: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(`${value}T00:00:00Z`))
}
