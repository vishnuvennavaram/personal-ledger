export interface HomeLoanPartPayment {
  id: string
  date: string
  amount_paise: number
}

export interface HomeLoanReset {
  id: string
  date: string
  annual_rate_bps: number
  emi_paise?: number
}

export interface HomeLoanInput {
  name: string
  outstanding_paise: number
  balance_date: string
  annual_rate_bps: number
  emi_paise: number
  first_emi_date: string
  part_payments: HomeLoanPartPayment[]
  resets: HomeLoanReset[]
}

export interface HomeLoan extends HomeLoanInput {
  id: 'primary' | 'personal'
  expenses_through: string
  created_at: string
  updated_at: string
}
