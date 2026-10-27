import type { Transaction } from '../types/transaction'
import { spreadsheetCell } from './csv'
import { amountForInput } from './money'

export function transactionCsv(transactions: Transaction[]): string {
  const rows = [
    ['Date', 'Description', 'Category', 'Type', 'Amount (INR)', 'Recurrence end date'],
    ...transactions.map((transaction) => [
      transaction.transaction_date, transaction.description, transaction.category,
      transaction.type, amountForInput(transaction.amount_paise), transaction.recurrence_end_date ?? '',
    ]),
  ]
  return rows.map((row) => row.map((value) => spreadsheetCell(value)).join(',')).join('\r\n')
}
