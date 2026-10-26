import type { HomeLoanInput } from '../types/homeLoan'

export function homeLoanInput(overrides: Partial<HomeLoanInput> = {}): HomeLoanInput {
  return {
    name: 'Home bank',
    outstanding_paise: 10000000,
    balance_date: '2026-01-01',
    annual_rate_bps: 1200,
    emi_paise: 1000000,
    first_emi_date: '2026-02-01',
    part_payments: [],
    resets: [],
    ...overrides,
  }
}
