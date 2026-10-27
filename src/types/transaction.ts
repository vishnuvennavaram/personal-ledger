export type TransactionType = 'income' | 'expense' | 'investment'

export interface TransactionInput {
  type: TransactionType
  amount_paise: number
  description: string
  category: string
  transaction_date: string
  recurrence_end_date?: string
}

export interface Transaction extends TransactionInput {
  card_payment_id?: string
  equity_contribution_id?: string
  equity_fund_id?: string
  loan_id?: string
  home_loan_id?: 'primary' | 'personal'
  chit_id?: string
  insurance_policy_id?: string
  insurance_payment_id?: string
  id: string
  created_at: string
  updated_at: string
}

export interface TransactionFilters {
  startMonth: string
  endMonth: string
  category: string
  type: TransactionType | ''
}
