export interface EquityFund {
  id: string
  name: string
  monthly_amount_paise: number | null
  annual_growth_percent?: number
  skipped_months?: string[]
}

export interface EquityContributionAllocation {
  fundId: string
  amount_paise: number
  transaction_id?: string
}

export interface EquityContributionInput {
  allocations: EquityContributionAllocation[]
  date: string
}

export interface EquityContribution extends EquityContributionInput {
  amount_paise: number
  archived?: boolean
  unallocated_amount_paise?: number
  transaction_id?: string
  id: string
  created_at: string
  updated_at: string
}

export interface EquityPortfolioInput {
  current_value_paise: number | null
  valuation_date: string | null
  annual_growth_percent?: number
  funds: EquityFund[]
  schedule_end_month: string | null
}

export interface EquityPortfolio extends EquityPortfolioInput {
  id: 'primary'
  created_at: string
  updated_at: string
  monthly_amount_paise?: number | null
}
