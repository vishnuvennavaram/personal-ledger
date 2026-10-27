import { describe, expect, it } from 'vitest'
import { chitEndDate, chitMonthlyTotal, chitMonths, chitNetPayout, chitPaymentMonth, chitPayoutForecast, chitSchedule, parseChitAmounts, validateChit, validateChitClosure } from './chits'
import { calculateMonthlyOutlook } from './equitySip'
import { chitInput } from '../test/chitFixtures'
import { exampleTransaction } from '../test/fixtures'

describe('chit investment schedules', () => {
  it('switches the payment summary only after the fifth, including year rollover', () => {
    expect(chitPaymentMonth('2026-10-03')).toBe('2026-10')
    expect(chitPaymentMonth('2026-10-05')).toBe('2026-10')
    expect(chitPaymentMonth('2026-10-06')).toBe('2026-11')
    expect(chitPaymentMonth('2026-12-06')).toBe('2027-01')
  })

  it('forecasts this month and the next two, grouping net payouts and exposing missing estimates', () => {
    const result = chitPayoutForecast([
      chitInput({ end_month: '2026-10', expected_payout_paise: 5000000, expected_charges_paise: 200000 }),
      chitInput({ end_month: '2026-10', expected_payout_paise: 1000000 }),
      chitInput({ end_month: '2026-11' }),
      chitInput({ end_month: '2026-12', expected_payout_paise: 2000000 }),
      chitInput({ end_month: '2027-01', expected_payout_paise: 9000000 }),
      chitInput({ end_month: '2026-09', expected_payout_paise: 9000000 }),
    ], '2026-10-25')
    expect(result.map(({ month, net_paise, missing }) => ({ month, net_paise, missing }))).toEqual([
      { month: '2026-10', net_paise: 5800000n, missing: 0 },
      { month: '2026-11', net_paise: 0n, missing: 1 },
      { month: '2026-12', net_paise: 2000000n, missing: 0 },
    ])
    expect(chitPayoutForecast([], '2026-10-25')).toEqual([])
    expect(chitPayoutForecast([chitInput({ end_month: '2027-01', expected_payout_paise: 10000 })], '2026-12-25')[0].month).toBe('2027-01')
  })
  it('generates consecutive months and parses pasted amounts in order', () => {
    expect(chitMonths('2026-12', 2)).toEqual(['2026-12', '2027-01'])
    expect(parseChitAmounts('12000\n13000\n14364', 5)).toEqual(['12000.00', '13000.00', '14364.00'])
    expect(parseChitAmounts('1,00,000.25\n0', 2)).toEqual(['100000.00', '0.00'])
    for (const count of [0, 1201, 1.5, NaN]) expect(() => chitMonths('2026-10', count)).toThrow()
    expect(() => chitMonths('9999-12', 2)).toThrow('calendar')
    expect(() => parseChitAmounts('12000\n13000', 1)).toThrow('no more than')
    expect(() => parseChitAmounts('bad', 1)).toThrow('Row 1')
    expect(() => parseChitAmounts('', 2)).toThrow('at least one')
  })

  it('deducts closure charges exactly and rejects invalid or non-positive net payouts', () => {
    expect(chitNetPayout(10000000, 500000)).toBe(9500000)
    expect(chitNetPayout(100001, 101)).toBe(99900)
    expect(chitNetPayout(100000, 0)).toBe(100000)
    for (const fee of [-1, 0.1, 100000, 100001, NaN]) expect(() => chitNetPayout(100000, fee)).toThrow()
  })

  it('validates optional payout estimates while preserving compatibility with existing chits', () => {
    expect(() => validateChit(chitInput())).not.toThrow()
    expect(() => validateChit(chitInput({ expected_payout_paise: 5000000, expected_charges_paise: 200000 }))).not.toThrow()
    for (const charges of [-1, 0.1, NaN]) {
      expect(() => validateChit(chitInput({ expected_charges_paise: charges }))).toThrow('Expected charges')
    }
    expect(() => validateChit(chitInput({ expected_payout_paise: 0 }))).toThrow('positive')
    expect(() => validateChit(chitInput({ expected_payout_paise: 10000, expected_charges_paise: 10000 }))).toThrow('less than')
  })

  it('imports all 20 installments from the supplied sample and derives its boundary months', () => {
    const amounts = [3700, 3760, 3820, 3880, 3940, 4005, 4070, 4135, 4200, 4265, 4335, 4405, 4475, 4545, 4620, 4695, 4770, 4845, 4920, 5000]
    const months = chitMonths('2026-07', 20)
    const parsedAmounts = parseChitAmounts(amounts.join('\n'), 20)
    const rows = months.map((month, index) => ({ month, amount: parsedAmounts[index] }))
    expect(rows[0]).toEqual({ month: '2026-07', amount: '3700.00' })
    expect(rows.at(-1)).toEqual({ month: '2028-02', amount: '5000.00' })
    const chit = chitInput({
      start_month: rows[0].month, end_month: rows.at(-1)!.month,
      overrides: rows.map((row, index) => ({ month: row.month, amount_paise: amounts[index] * 100 })),
    })
    expect(chitMonthlyTotal([chit], '2026-10')).toBe(388000n)
    expect(chitMonthlyTotal([chit], '2026-11')).toBe(394000n)
    expect(chitSchedule(chit).reduce((total, row) => total + row.amount_paise, 0)).toBe(8638500)
    expect(chitEndDate(chit)).toBe('2028-02-29')
  })
  it('includes both boundary months, applies exact variable amounts, and supports skipped installments', () => {
    expect(chitSchedule(chitInput({
      start_month: '2026-12', end_month: '2027-02',
      overrides: [{ month: '2027-01', amount_paise: 123456 }, { month: '2027-02', amount_paise: 0 }],
    }))).toEqual([
      { month: '2026-12', amount_paise: 1000000 },
      { month: '2027-01', amount_paise: 123456 },
      { month: '2027-02', amount_paise: 0 },
    ])
  })

  it('totals independent schedules without counting early payouts or extending completed chits', () => {
    const chits = [
      chitInput({ payouts: [{ id: 'paid', date: '2026-08-05', amount_paise: 5000000 }] }),
      chitInput({ start_month: '2026-11', end_month: '2027-01', monthly_amount_paise: 500000 }),
    ]
    expect(chitMonthlyTotal(chits, '2026-07')).toBe(0n)
    expect(chitMonthlyTotal(chits, '2026-10')).toBe(1000000n)
    expect(chitMonthlyTotal(chits, '2026-11')).toBe(1500000n)
    expect(chitMonthlyTotal(chits, '2027-01')).toBe(500000n)
    expect(chitMonthlyTotal(chits, '2027-02')).toBe(0n)
  })

  it('rejects invalid dates, amounts, duplicate/out-of-range overrides, payout IDs, and oversized schedules', () => {
    const invalid = [
      chitInput({ name: ' ' }), chitInput({ end_month: '2026-07' }), chitInput({ start_month: '2026-13' }),
      chitInput({ monthly_amount_paise: 0 }), chitInput({ monthly_amount_paise: Number.MAX_SAFE_INTEGER + 1 }),
      chitInput({ overrides: [{ month: '2027-01', amount_paise: 1 }] }),
      chitInput({ overrides: [{ month: '2026-10', amount_paise: -1 }] }),
      chitInput({ overrides: [{ month: '2026-10', amount_paise: 1 }, { month: '2026-10', amount_paise: 2 }] }),
      chitInput({ payouts: [{ id: 'p', date: '2026-10-26', amount_paise: 1 }] }),
      chitInput({ payouts: [{ id: 'p', date: '2026-07-31', amount_paise: 1 }] }),
      chitInput({ payouts: [{ id: 'p', date: '2026-08-01', amount_paise: 0 }] }),
      chitInput({ payouts: [{ id: 'p', date: '2026-08-01', amount_paise: 1 }, { id: 'p', date: '2026-09-01', amount_paise: 1 }] }),
      chitInput({ start_month: '2000-01', end_month: '2100-01' }),
    ]
    for (const input of invalid) expect(() => validateChit(input, '2026-10-25')).toThrow()
    expect(chitSchedule(chitInput({ start_month: '2000-01', end_month: '2099-12' }))).toHaveLength(1200)
  })

  it('uses end-of-month completion including leap years and validates approved income dates', () => {
    const chit = chitInput({ start_month: '2024-01', end_month: '2024-02' })
    expect(chitEndDate(chit)).toBe('2024-02-29')
    expect(() => validateChitClosure(chit, '2024-02-28', 100, '2026-10-25')).toThrow('end date')
    expect(() => validateChitClosure(chit, '2026-10-26', 100, '2026-10-25')).toThrow('between')
    expect(() => validateChitClosure(chit, '2026-10-25', 0, '2026-10-25')).toThrow('positive')
    expect(() => validateChitClosure(chit, '2024-02-29', 100, '2026-10-25')).not.toThrow()
    expect(() => validateChitClosure(chit, '2024-02-28', 100, '2026-10-25', true)).not.toThrow()
    expect(() => validateChitClosure(chit, '2023-12-31', 100, '2026-10-25', true)).toThrow('between')
  })

  it('projects chit investments by month without including contributions or payout income in consumed expenses', () => {
    const schedule = chitSchedule(chitInput({
      overrides: [{ month: '2026-12', amount_paise: 900000 }],
    }))
    const outlook = calculateMonthlyOutlook([
      exampleTransaction({ type: 'expense', amount_paise: 60000, transaction_date: '2026-09-01' }),
      exampleTransaction({ type: 'investment', amount_paise: 1000000, transaction_date: '2026-09-01' }),
      exampleTransaction({ type: 'income', amount_paise: 5000000, transaction_date: '2026-09-01' }),
    ], null, 3, 6, '2026-10', [], schedule)
    expect(outlook.rows.map((row) => row.chits)).toEqual([1000000n, 900000n, 0n])
    expect(outlook.rows.map((row) => row.expenses)).toEqual([10000n, 10000n, 10000n])
    expect(outlook.projectedInvestments).toBe(1900000n)
    expect(outlook.projectedOutflow).toBe(1930000n)
  })
})
