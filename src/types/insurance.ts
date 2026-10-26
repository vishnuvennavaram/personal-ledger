export interface InsurancePayment {
  id: string
  due_date: string
  payment_date: string
  amount_paise: number
}

export interface InsuranceInput {
  name: string
  policy_number?: string
  insurer: string
  annual_premium_paise: number
  first_due_date: string
  last_due_date: string | null
  payments: InsurancePayment[]
}

export interface InsurancePolicy extends InsuranceInput {
  id: string
  created_at: string
  updated_at: string
}
