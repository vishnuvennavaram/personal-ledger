export type TransactionType = 'income' | 'expense'

export interface TransactionInput {
  type: TransactionType
  amount_paise: number
  description: string
  category: string
  transaction_date: string
}

export interface Transaction extends TransactionInput {
  id: string
  created_at: string
  updated_at: string
}

export interface TransactionFilters {
  month: string
  category: string
  type: TransactionType | ''
}
