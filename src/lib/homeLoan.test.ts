import { describe, expect, it } from 'vitest'
import { homeLoanInput } from '../test/homeLoanFixtures'
import { calculateHomeLoan, validateHomeLoan } from './homeLoan'
import { calculateMonthlyOutlook } from './equitySip'
import { exampleTransaction } from '../test/fixtures'

describe('home-loan amortization', () => {
  it('matches the personal bank schedule payoff after whole-rupee interest rounding', () => {
    const input = {
      ...homeLoanInput({
        name: 'HDFC personal loan', outstanding_paise: 17903100, balance_date: '2026-10-07',
        annual_rate_bps: 1105, emi_paise: 2331600, first_emi_date: '2026-11-07',
      }),
      id: 'personal' as const,
    }
    const plan = calculateHomeLoan(input, '2026-10-27')
    expect(plan.rows).toHaveLength(8)
    expect(plan.payoff_date).toBe('2027-06-07')
    expect(plan.total_interest_paise).toBe(749700n)
    expect(plan.rows[0]).toMatchObject({
      date: '2026-11-07', amount_paise: 2331600, principal_paise: 2166700,
      interest_paise: 164900, balance_paise: 15736400,
    })
    expect(plan.rows.at(-1)).toMatchObject({
      date: '2027-06-07', amount_paise: 2331600, balance_paise: 0,
    })
  })

  it('uses monthly reducing balance and stops at a smaller final EMI', () => {
    const input = homeLoanInput()
    const plan = calculateHomeLoan(input, '2026-03-01')
    expect(plan.rows[0]).toMatchObject({
      date: '2026-02-01', amount_paise: 1000000, interest_paise: 100000,
      principal_paise: 900000, balance_paise: 9100000,
    })
    expect(plan.rows[1]).toMatchObject({ interest_paise: 91000, balance_paise: 8191000 })
    expect(plan.outstanding_paise).toBe(8191000)
    expect(plan.rows.at(-1)!.balance_paise).toBe(0)
    expect(plan.rows.at(-1)!.amount_paise).toBeLessThan(input.emi_paise)
    expect(plan.rows.reduce((sum, row) => sum + BigInt(row.principal_paise), 0n)).toBe(BigInt(input.outstanding_paise))
    expect(plan.rows.every((row) => row.amount_paise === row.principal_paise + row.interest_paise)).toBe(true)
    expect(plan.remaining_emis).toBe(plan.rows.length - 2)
  })

  it('handles zero interest, exact payoff, and month-end clamping without date drift', () => {
    const plan = calculateHomeLoan(homeLoanInput({
      balance_date: '2024-01-01', first_emi_date: '2024-01-31',
      outstanding_paise: 40000, emi_paise: 10000, annual_rate_bps: 0,
    }), '2026-10-25')
    expect(plan.rows.map((row) => row.date)).toEqual(['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30'])
    expect(plan.total_interest_paise).toBe(0n)
    expect(plan.outstanding_paise).toBe(0)
    expect(plan.remaining_emis).toBe(0)
  })

  it('applies part payments before same-day EMI and shortens tenure at unchanged EMI', () => {
    const base = calculateHomeLoan(homeLoanInput(), '2026-10-25')
    const plan = calculateHomeLoan(homeLoanInput({
      part_payments: [{ id: 'part', date: '2026-02-01', amount_paise: 4000000 }],
    }), '2026-10-25')
    expect(plan.rows.slice(0, 2)).toMatchObject([
      { kind: 'part', amount_paise: 4000000, balance_paise: 6000000 },
      { kind: 'emi', interest_paise: 60000, amount_paise: 1000000, balance_paise: 5060000 },
    ])
    expect(plan.payoff_date < base.payoff_date).toBe(true)
    expect(plan.total_interest_paise < base.total_interest_paise).toBe(true)
    expect(plan.current_emi_paise).toBe(1000000)
  })

  it('applies dated rate resets and optional revised EMI without rewriting earlier periods', () => {
    const base = calculateHomeLoan(homeLoanInput(), '2026-03-15')
    const plan = calculateHomeLoan(homeLoanInput({
      resets: [
        { id: 'future', date: '2026-05-01', annual_rate_bps: 600, emi_paise: 2000000 },
        { id: 'now', date: '2026-03-01', annual_rate_bps: 2400 },
      ],
    }), '2026-03-15')
    expect(plan.rows[0]).toEqual(base.rows[0])
    expect(plan.rows[1]).toMatchObject({ interest_paise: 182000, amount_paise: 1000000 })
    expect(plan.current_rate_bps).toBe(2400)
    expect(plan.current_emi_paise).toBe(1000000)
    expect(plan.rows.find((row) => row.date === '2026-05-01')).toMatchObject({ annual_rate_bps: 600, amount_paise: 2000000 })
  })

  it('rejects non-amortizing EMIs and overpayments rather than producing a false payoff', () => {
    expect(() => calculateHomeLoan(homeLoanInput({ emi_paise: 100000 }))).toThrow('does not cover')
    expect(() => calculateHomeLoan(homeLoanInput({
      resets: [{ id: 'reset', date: '2026-03-01', annual_rate_bps: 10000 }],
      emi_paise: 200000,
    }))).toThrow('does not cover')
    expect(() => calculateHomeLoan(homeLoanInput({
      part_payments: [{ id: 'part', date: '2026-02-01', amount_paise: 10000001 }],
    }))).toThrow('exceeds')
    expect(() => calculateHomeLoan(homeLoanInput({
      annual_rate_bps: 0, emi_paise: 1,
    }))).toThrow('100 years')
    expect(() => calculateHomeLoan(homeLoanInput({
      outstanding_paise: 1000, annual_rate_bps: 0,
      part_payments: [{ id: 'late', date: '2026-03-01', amount_paise: 100 }],
    }))).toThrow('already been repaid')
  })

  it('allows an exact full-principal part payment and rejects invalid dates and duplicate changes', () => {
    const plan = calculateHomeLoan(homeLoanInput({
      part_payments: [{ id: 'part', date: '2026-01-15', amount_paise: 10000000 }],
    }))
    expect(plan.rows).toHaveLength(1)
    expect(plan.payoff_date).toBe('2026-01-15')
    expect(plan.total_interest_paise).toBe(0n)
    expect(() => validateHomeLoan(homeLoanInput({ first_emi_date: '2026-01-01' }))).toThrow('after')
    expect(() => validateHomeLoan(homeLoanInput({ balance_date: '9999-01-01' }))).toThrow('on or before')
    expect(() => validateHomeLoan(homeLoanInput({ annual_rate_bps: 10001 }))).toThrow('0 and 100')
    expect(() => validateHomeLoan(homeLoanInput({
      part_payments: [{ id: 'future', date: '9999-01-01', amount_paise: 100 }],
    }))).toThrow('future-dated')
    expect(() => validateHomeLoan(homeLoanInput({
      resets: [
        { id: 'one', date: '2026-02-01', annual_rate_bps: 900 },
        { id: 'two', date: '2026-02-01', annual_rate_bps: 800 },
      ],
    }))).toThrow('one rate reset')
  })

  it('adds scheduled home-loan expenses to outlook only until payoff without averaging them twice', () => {
    const plan = calculateHomeLoan(homeLoanInput({
      outstanding_paise: 200000, emi_paise: 100000, annual_rate_bps: 0,
      balance_date: '2026-10-01', first_emi_date: '2026-11-01',
    }))
    const outlook = calculateMonthlyOutlook([
      exampleTransaction({ type: 'expense', amount_paise: 6000, transaction_date: '2026-09-01' }),
      exampleTransaction({ type: 'expense', home_loan_id: 'primary', amount_paise: 100000, transaction_date: '2026-09-01' }),
    ], null, 3, 6, '2026-10', plan.rows)
    expect(outlook.averageMonthlyExpenses).toBe(1000n)
    expect(outlook.rows.map((row) => row.expenses)).toEqual([101000n, 101000n, 1000n])
    expect(outlook.projectedExpenses).toBe(203000n)
  })
})
