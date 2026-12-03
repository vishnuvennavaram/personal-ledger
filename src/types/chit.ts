export interface ChitInput {
  name: string
  start_month: string
  end_month: string
  monthly_amount_paise: number
  expected_payout_paise?: number
  expected_charges_paise?: number
  overrides: { month: string; amount_paise: number }[]
  payouts: { id: string; date: string; amount_paise: number }[]
}

export interface Chit extends ChitInput {
  id: string
  posted_through: string
  payment_tracking?: 'explicit'
  reversed_months?: string[]
  created_at: string
  updated_at: string
}
