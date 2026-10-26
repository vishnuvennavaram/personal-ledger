import type { ChitInput } from '../types/chit'

export function chitInput(overrides: Partial<ChitInput> = {}): ChitInput {
  return {
    name: 'Family chit', start_month: '2026-08', end_month: '2026-12',
    monthly_amount_paise: 1000000, overrides: [], payouts: [], ...overrides,
  }
}
