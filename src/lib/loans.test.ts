import { describe, expect, it } from 'vitest'
import { calculateLoan, cashFlowByMonth, commitmentStatus, parseRate, parseWholeRupees, validateLoan } from './loans'
import { exampleLoan, exampleLoanInput, payment } from '../test/loanFixtures'

describe('loan entry validation', () => {
  it('accepts grouped amounts and rounds decimal input to whole rupees', () => {
    expect(parseWholeRupees('50000')).toBe(5000000)
    expect(parseWholeRupees('65,000.50')).toBe(6500100)
    expect(parseRate('0')).toBe(0)
    expect(parseRate('12.25')).toBe(1225)
    expect(validateLoan(exampleLoanInput({ platform: ' ', annual_rate_bps: 0 })).platform).toBe('Personal')
  })
  it.each(['0', '-1', '1e3', '', '90071992547410'])(
    'rejects non-positive or unsafe amount %s', (value) => expect(() => parseWholeRupees(value)).toThrow(),
  )
  it.each(['-1', '', 'Infinity', '1e2', '1000.01', '1.001'])(
    'rejects invalid annual rate %s', (value) => expect(() => parseRate(value)).toThrow(),
  )
  it.each([
    { name: '' }, { annual_rate_bps: -1 }, { principal_paise: 10001 },
    { start_date: '2026-02-30' }, { start_date: '9999-01-01' },
    { payments: [payment('a', '2026-01-09', 1)] },
    { payments: [payment('a', '9999-01-01', 1)] },
    { commitments: [payment('a', '2026-02-30', 1)] },
    { payments: [payment('a', '2026-01-10', 1), payment('a', '2026-01-10', 2)] },
  ])('rejects invalid loan/history %o', (overrides) => {
    expect(() => validateLoan(exampleLoanInput(overrides))).toThrow()
  })
})

describe('monthly simple-interest engine', () => {
  it('retains unpaid interest after a manual principal allocation and reduces future accrual', () => {
    const loan = exampleLoanInput({ payments: [{
      ...payment('manual', '2026-02-10', 10000), interest_override_paise: 10000,
    }] })
    expect(calculateLoan(loan, '2026-02-10')).toMatchObject({ principal: 4010000n, interest: 40000n })
    expect(calculateLoan(loan, '2026-03-10')).toMatchObject({ principal: 4010000n, interest: 80100n })
  })
  it.each([-100, 1, 1000001])('rejects invalid manual interest %s', (interest_override_paise) => {
    expect(() => validateLoan(exampleLoanInput({ payments: [{
      ...payment('manual', '2026-02-10', 10000), interest_override_paise,
    }] }))).toThrow()
  })
  it.each([
    ['2026-01-09', 0n, 0n],
    ['2026-01-10', 5000000n, 0n],
    ['2026-01-25', 5000000n, 25000n],
    ['2026-02-10', 5000000n, 50000n],
    ['2026-02-25', 5000000n, 75000n],
    ['2027-01-10', 5000000n, 600000n],
  ])('calculates agreed balance as of %s', (date, principal, interest) => {
    expect(calculateLoan(exampleLoanInput(), date)).toMatchObject({ principal, interest })
  })
  it('starts interest on an additional advance from its own date', () => {
    const loan = exampleLoanInput({ advances: [{ id: 'later', date: '2026-02-10', amount_paise: 2000000 }] })
    expect(calculateLoan(loan, '2026-02-10')).toMatchObject({ principal: 7000000n, interest: 50000n })
    expect(calculateLoan(loan, '2026-03-10')).toMatchObject({ principal: 7000000n, interest: 120000n })
  })
  it('adds anniversary interest before applying the payment, interest first', () => {
    const loan = exampleLoanInput({ payments: [payment('a', '2026-02-10', 10000)] })
    const balance = calculateLoan(loan, '2026-02-10')
    expect(balance).toMatchObject({ principal: 4050000n, interest: 0n, interestPaid: 50000n, principalPaid: 950000n })
    expect(balance.allocations[0]).toMatchObject({ amount_paise: 1000000n, interest_paise: 50000n, principal_paise: 950000n })
    expect(calculateLoan(loan, '2026-03-10').interest).toBe(40500n)
  })
  it('reduces interest from the date of a mid-month principal repayment', () => {
    const loan = exampleLoanInput({ payments: [payment('a', '2026-01-25', 10250)] })
    expect(calculateLoan(loan, '2026-02-10')).toMatchObject({ principal: 4000000n, interest: 20000n, interestPaid: 25000n })
  })
  it('does not compound unpaid interest or unpaid interest after a partial interest payment', () => {
    const loan = exampleLoanInput({ payments: [payment('a', '2026-02-10', 100)] })
    expect(calculateLoan(loan, '2026-03-10')).toMatchObject({ principal: 5000000n, interest: 90000n, interestPaid: 10000n, principalPaid: 0n })
  })
  it('caps a partial period at 30 units and charges exactly twelve monthly periods in a year', () => {
    const loan = exampleLoanInput({ start_date: '2026-01-01' })
    expect(calculateLoan(loan, '2026-01-31').interest).toBe(50000n)
    expect(calculateLoan(loan, '2026-02-01').interest).toBe(50000n)
    expect(calculateLoan(loan, '2027-01-01').interest).toBe(600000n)
  })
  it('clamps anniversaries to short months without drifting away from the original day', () => {
    const loan = exampleLoanInput({ start_date: '2024-01-31' })
    expect(calculateLoan(loan, '2024-02-29').interest).toBe(50000n)
    expect(calculateLoan(loan, '2024-03-30').interest).toBe(100000n)
    expect(calculateLoan(loan, '2024-03-31').interest).toBe(100000n)
    expect(calculateLoan(loan, '2024-04-30').interest).toBe(150000n)
  })
  it('rounds half a rupee up, with no floating-point calculations', () => {
    expect(calculateLoan(exampleLoanInput({ principal_paise: 10000, annual_rate_bps: 600 }), '2026-02-10').interest).toBe(100n)
    expect(calculateLoan(exampleLoanInput({ principal_paise: 10000, annual_rate_bps: 599 }), '2026-02-10').interest).toBe(0n)
  })
  it('uses cumulative monthly rounding across irregular payments', () => {
    const loan = exampleLoanInput({
      principal_paise: 100000,
      payments: [payment('a', '2026-01-11', 1), payment('b', '2026-01-12', 1)],
    })
    expect(calculateLoan(loan, '2026-01-12')).toMatchObject({ principal: 99900n, interest: 0n, interestPaid: 100n, principalPaid: 100n })
  })
  it('supports zero-rate loans, full closure, and no interest after closure', () => {
    const loan = exampleLoanInput({ annual_rate_bps: 0, payments: [payment('a', '2026-01-20', 50000)] })
    expect(calculateLoan(loan, '2028-01-20')).toMatchObject({ principal: 0n, interest: 0n, principalPaid: 5000000n })
    const interestLoan = exampleLoanInput({ payments: [payment('a', '2026-02-10', 50500)] })
    expect(calculateLoan(interestLoan, '2028-01-20')).toMatchObject({ total: 0n, interestPaid: 50000n })
  })
  it('uses only payments through the calculation date, and retains same-day entry order', () => {
    const loan = exampleLoanInput({ payments: [payment('a', '2026-02-10', 100), payment('b', '2026-02-10', 10000)] })
    expect(calculateLoan(loan, '2026-02-09').paid).toBe(0n)
    expect(calculateLoan(loan, '2026-02-10').allocations.map((item) => item.id)).toEqual(['a', 'b'])
  })
  it('rejects overpayments and a backdated edit that makes a later payment excessive', () => {
    expect(() => validateLoan(exampleLoanInput({ payments: [payment('a', '2026-01-10', 50001)] }))).toThrow('exceeds')
    expect(() => validateLoan(exampleLoanInput({ payments: [
      payment('a', '2026-02-10', 10000), payment('b', '2026-02-10', 50500),
    ] }))).toThrow('exceeds')
  })
  it('uses the same balance rules for borrowing without calling principal income', () => {
    const loan = exampleLoanInput({ direction: 'borrowed', payments: [payment('a', '2026-02-10', 10000)] })
    expect(calculateLoan(loan, '2026-02-10')).toMatchObject({ principal: 4050000n, interestPaid: 50000n })
  })
  it('supports the last calendar year without crossing an invalid anniversary', () => {
    const loan = exampleLoanInput({ start_date: '9999-12-01' })
    expect(calculateLoan(loan, '9999-12-31').interest).toBe(50000n)
  })
})

describe('commitments and projections', () => {
  it('applies actual payments to earliest commitments, including partial and early payments', () => {
    const loan = exampleLoanInput({
      commitments: [payment('first', '2026-02-10', 6000), payment('second', '2026-03-10', 6000)],
      payments: [payment('actual', '2026-02-05', 10000)],
    })
    expect(commitmentStatus(loan, '2026-03-11')).toMatchObject([
      { id: 'first', remaining: 0n, overdue: false },
      { id: 'second', remaining: 200000n, overdue: true },
    ])
    expect(commitmentStatus(loan, '2026-03-10')[1].overdue).toBe(false)
  })
  it('does not invent due dates or count accrued interest as an overdue commitment', () => {
    expect(commitmentStatus(exampleLoanInput(), '2026-10-01')).toEqual([])
  })
  it('marks all commitments fulfilled when the loan is actually closed', () => {
    const loan = exampleLoanInput({
      annual_rate_bps: 0, payments: [payment('p', '2026-02-10', 50000)],
      commitments: [payment('due', '2026-03-10', 60000)],
    })
    expect(commitmentStatus(loan, '2026-03-11')[0]).toMatchObject({ remaining: 0n, overdue: false })
  })
  it('separates actual principal/interest returns, expected receipts, borrowing payments and overdue amounts', () => {
    const lent = exampleLoan({
      payments: [payment('p', '2026-02-10', 10000)],
      commitments: [payment('past', '2026-02-15', 12000), payment('future', '2026-04-10', 10000)],
    })
    const borrowed = exampleLoan({
      id: 'borrowed', direction: 'borrowed', payments: [payment('p', '2026-02-10', 1000)],
      commitments: [payment('future', '2026-04-10', 5000)],
    })
    expect(cashFlowByMonth([lent, borrowed], '2026-03-01')).toEqual([
      { month: '2026-02', received: 1000000n, paid: 100000n, expectedIn: 0n, expectedOut: 0n, interestIn: 50000n, interestOut: 50000n },
      { month: '2026-04', received: 0n, paid: 0n, expectedIn: 1000000n, expectedOut: 400000n, interestIn: 0n, interestOut: 0n },
    ])
    expect(commitmentStatus(lent, '2026-03-01')[0]).toMatchObject({ overdue: true, remaining: 200000n })
  })
})
