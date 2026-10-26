import type { InsuranceInput, InsurancePolicy } from '../types/insurance'

export function insuranceInput(overrides: Partial<InsuranceInput> = {}): InsuranceInput {
  return {
    name: 'Car insurance', insurer: 'My insurer', annual_premium_paise: 1500000,
    first_due_date: '2026-11-15', last_due_date: null, payments: [], ...overrides,
  }
}

export function insurancePolicy(overrides: Partial<InsurancePolicy> = {}): InsurancePolicy {
  return {
    ...insuranceInput(), id: 'policy', created_at: '2026-10-25T12:00:00Z',
    updated_at: '2026-10-25T12:00:00Z', ...overrides,
  }
}
