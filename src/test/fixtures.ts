import type { Transaction, TransactionInput } from '../types/transaction'

export const exampleInput: TransactionInput = {
  type: 'expense',
  amount_paise: 12550,
  description: 'Groceries',
  category: 'Food & groceries',
  transaction_date: '2026-10-25',
}

export function exampleTransaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    ...exampleInput,
    id: '7d27e929-bbc8-49d7-913b-6012b9cff868',
    created_at: '2026-10-25T08:00:00.000Z',
    updated_at: '2026-10-25T08:00:00.000Z',
    ...overrides,
  }
}
