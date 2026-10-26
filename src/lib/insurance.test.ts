import { describe, expect, it } from 'vitest'
import { insuranceReminders, insuranceRenewals, validateInsurance } from './insurance'
import { calculateMonthlyOutlook } from './equitySip'
import { insuranceInput, insurancePolicy } from '../test/insuranceFixtures'
import { exampleTransaction } from '../test/fixtures'

describe('annual insurance renewals and expense projections', () => {
  it('reminds exactly 60 calendar days ahead, retains overdue dues, and omits paid or ended renewals', () => {
    const policies = [
      insurancePolicy({ id: 'boundary', first_due_date: '2026-12-24' }),
      insurancePolicy({ id: 'later', first_due_date: '2026-12-25' }),
      insurancePolicy({ id: 'today', first_due_date: '2026-10-25' }),
      insurancePolicy({ id: 'overdue', first_due_date: '2025-10-24', last_due_date: '2025-10-24' }),
      insurancePolicy({ id: 'paid', first_due_date: '2026-11-15', payments: [
        { id: 'p', due_date: '2026-11-15', payment_date: '2026-10-01', amount_paise: 1500000 },
      ] }),
    ]
    expect(insuranceReminders(policies, '2026-10-25').map((row) => [row.policy.id, row.daysUntilDue])).toEqual([
      ['overdue', -366], ['today', 0], ['boundary', 60],
    ])
    expect(insuranceReminders([insurancePolicy({ first_due_date: '2024-02-29', payments: [
      { id: 'p', due_date: '2024-02-29', payment_date: '2024-02-29', amount_paise: 1500000 },
    ] })], '2024-12-30').map((row) => [row.date, row.daysUntilDue])).toEqual([['2025-02-28', 60]])
    expect(() => insuranceReminders([], '2026-02-30')).toThrow('valid')
  })

  it('uses renewal dates rather than registration dates for the 60-day window', () => {
    const registeredToday = insurancePolicy({ first_due_date: '2027-03-15' })
    expect(insuranceReminders([registeredToday], '2026-10-25')).toEqual([])
    expect(insuranceReminders([registeredToday], '2027-01-14').map((row) => row.date)).toEqual(['2027-03-15'])
    const registeredEarlier = insurancePolicy({
      first_due_date: '2026-12-24', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z',
    })
    expect(insuranceReminders([registeredEarlier], '2026-10-25').map((row) => row.date)).toEqual(['2026-12-24'])
  })

  it('projects annual full premiums only on due dates and respects the inclusive last due date', () => {
    const policy = insuranceInput({ last_due_date: '2028-11-15' })
    expect(insuranceRenewals(policy, '2026-01-01', '2030-12-31')).toEqual([
      { date: '2026-11-15', amount_paise: 1500000 },
      { date: '2027-11-15', amount_paise: 1500000 },
      { date: '2028-11-15', amount_paise: 1500000 },
    ])
    expect(insuranceRenewals(policy, '2027-11-16', '2028-11-14')).toEqual([])
  })

  it('clamps leap-day renewals without date drift', () => {
    const policy = insuranceInput({ first_due_date: '2024-02-29' })
    expect(insuranceRenewals(policy, '2024-01-01', '2028-12-31').map((row) => row.date)).toEqual([
      '2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29',
    ])
  })

  it('supports manual early and late payments and removes only their matched renewals from projections', () => {
    const policy = insuranceInput({ payments: [
      { id: 'a', due_date: '2026-11-15', payment_date: '2026-10-01', amount_paise: 1400000 },
    ] })
    expect(insuranceRenewals(policy, '2026-01-01', '2027-12-31')).toEqual([
      { date: '2027-11-15', amount_paise: 1500000 },
    ])
    expect(() => validateInsurance(insuranceInput({
      first_due_date: '2025-11-15',
      payments: [{ id: 'p', due_date: '2025-11-15', payment_date: '2026-01-01', amount_paise: 1500001 }],
    }), '2026-10-25')).not.toThrow()
  })

  it('rejects invalid policy dates, nonpositive amounts, future payments, duplicate renewals and IDs', () => {
    const payment = { id: 'p', due_date: '2026-11-15', payment_date: '2026-10-01', amount_paise: 10000 }
    const invalid = [
      insuranceInput({ name: ' ' }), insuranceInput({ insurer: 'a'.repeat(101) }),
      insuranceInput({ annual_premium_paise: 0 }), insuranceInput({ annual_premium_paise: Number.MAX_SAFE_INTEGER + 1 }),
      insuranceInput({ first_due_date: '2026-02-30' }), insuranceInput({ last_due_date: '2025-01-01' }),
      insuranceInput({ payments: [payment, { ...payment, id: 'q' }] }),
      insuranceInput({ payments: [payment, { ...payment, due_date: '2027-11-15' }] }),
      insuranceInput({ payments: [{ ...payment, due_date: '2026-11-16' }] }),
      insuranceInput({ payments: [{ ...payment, payment_date: '2026-10-26' }] }),
      insuranceInput({ payments: [{ ...payment, amount_paise: 0 }] }),
    ]
    for (const policy of invalid) expect(() => validateInsurance(policy, '2026-10-25')).toThrow()
  })

  it('keeps insurance out of expense averaging, adds full unpaid due-month premiums, and never investments', () => {
    const rows = insuranceRenewals(insuranceInput(), '2026-01-01', '2028-12-31')
    const outlook = calculateMonthlyOutlook([
      exampleTransaction({ type: 'expense', amount_paise: 60000, transaction_date: '2026-09-01' }),
      { ...exampleTransaction({ type: 'expense', amount_paise: 1200000, transaction_date: '2026-09-15' }), insurance_policy_id: 'old' },
    ], null, 14, 6, '2026-10', [], [], rows)
    expect(outlook.averageMonthlyExpenses).toBe(10000n)
    expect(outlook.rows[0]).toMatchObject({ month: '2026-11', expenses: 1510000n, insurance: 1500000n, investments: 0n })
    expect(outlook.rows[1]).toMatchObject({ month: '2026-12', expenses: 10000n, insurance: 0n })
    expect(outlook.rows[12]).toMatchObject({ month: '2027-11', insurance: 1500000n })
    expect(outlook.projectedExpenses).toBe(3140000n)
  })
})
