export interface LoanPayment {
  id: string
  date: string
  amount_paise: number
  interest_override_paise?: number
}

export interface LoanCommitment {
  id: string
  date: string
  amount_paise: number
}

export interface LoanAdvance {
  id: string
  date: string
  amount_paise: number
}

export interface LoanInput {
  name: string
  platform: string
  direction: 'lent' | 'borrowed'
  principal_paise: number
  annual_rate_bps: number
  start_date: string
  advances?: LoanAdvance[]
  payments: LoanPayment[]
  commitments: LoanCommitment[]
}

export interface Loan extends LoanInput {
  id: string
  created_at: string
  updated_at: string
}
