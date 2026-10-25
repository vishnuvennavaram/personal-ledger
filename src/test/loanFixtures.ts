import type { Loan, LoanInput, LoanPayment } from '../types/loan'

export function exampleLoanInput(overrides: Partial<LoanInput> = {}): LoanInput {
  return {
    name: 'Test loan', platform: 'Personal', direction: 'lent',
    principal_paise: 5000000, annual_rate_bps: 1200, start_date: '2026-01-10',
    payments: [], commitments: [], ...overrides,
  }
}

export function exampleLoan(overrides: Partial<Loan> = {}): Loan {
  return {
    ...exampleLoanInput(), id: 'test-loan',
    created_at: '2026-01-10T00:00:00.000Z',
    updated_at: '2026-01-10T00:00:00.000Z', ...overrides,
  }
}

export function payment(id: string, date: string, rupees: number): LoanPayment {
  return { id, date, amount_paise: rupees * 100 }
}
