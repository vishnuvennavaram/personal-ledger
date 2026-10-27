import { describe, expect, it } from 'vitest'
import { exampleLoanInput, payment } from '../test/loanFixtures'
import { monthlyLoanStatement, statementColumns, statementText, statementTotals, statementValues } from './loanStatement'
import { calculateLoan } from './loans'

describe('monthly loan statement', () => {
  it('includes empty months, anniversary payments once, and the partial final period', () => {
    const loan = exampleLoanInput({ payments: [payment('p', '2026-02-10', 10000)] })
    const rows = monthlyLoanStatement(loan, '2026-03-25')
    expect(rows.map((row) => row.to)).toEqual(['2026-02-10', '2026-03-10', '2026-03-25'])
    expect(rows[0]).toMatchObject({
      openingPrincipal: 5000000n, openingInterest: 0n, interestAccrued: 50000n,
      payment: 1000000n, principalPaid: 950000n, interestPaid: 50000n, total: 4050000n,
    })
    expect(rows[1]).toMatchObject({ payment: 0n, interestAccrued: 40500n, total: 4090500n })
    expect(rows[2].total).toBe(calculateLoan(loan, '2026-03-25').total)
    for (const row of rows) {
      expect(row.openingPrincipal - row.principalPaid).toBe(row.closingPrincipal)
      expect(row.openingInterest + row.interestAccrued - row.interestPaid).toBe(row.closingInterest)
    }
  })
  it('shows additional principal in the period ending on each advance date', () => {
    const loan = exampleLoanInput({ advances: [
      { id: 'later', date: '2026-02-10', amount_paise: 2000000 },
    ] })
    const rows = monthlyLoanStatement(loan, '2026-03-10')
    expect(rows[0]).toMatchObject({ additionalPrincipal: 2000000n, closingPrincipal: 7000000n })
    expect(rows[1]).toMatchObject({ additionalPrincipal: 0n, interestAccrued: 70000n, total: 7120000n })
    expect(statementColumns).toEqual([
      'From', 'Opening overall amount', 'Additional principal', 'Interest accrued', 'Repayment', 'Closure amount',
    ])
    expect(statementValues(rows[0])).toEqual(['10 Jan 26', '50,000', '20,000', '500', '0', '70,500'])
    expect(statementTotals(rows)).toEqual(['Total', '', '20,000', '1,200', '0', '71,200'])
    expect(statementText(loan, '2026-03-10', rows, ',')).toContain('"Additional principal through as-of date (INR)","20,000"')
  })
  it('honors month-end anchors and payments at inception and excludes future records', () => {
    const loan = exampleLoanInput({
      start_date: '2026-01-31', annual_rate_bps: 0,
      payments: [payment('start', '2026-01-31', 1000), payment('future', '2026-04-01', 2000)],
    })
    const rows = monthlyLoanStatement(loan, '2026-03-31')
    expect(rows.map((row) => row.to)).toEqual(['2026-02-28', '2026-03-31'])
    expect(rows.map((row) => row.payment)).toEqual([100000n, 0n])
    expect(rows[1].total).toBe(4900000n)
    expect(monthlyLoanStatement(loan, loan.start_date)[0].payment).toBe(100000n)
  })
  it('preserves manual allocations and rejects pre-inception dates', () => {
    const loan = exampleLoanInput({ payments: [{
      ...payment('p', '2026-02-10', 10000), interest_override_paise: 10000,
    }] })
    expect(monthlyLoanStatement(loan, '2026-02-10')[0]).toMatchObject({
      principalPaid: 990000n, interestPaid: 10000n, closingInterest: 40000n,
    })
    expect(() => monthlyLoanStatement(loan, '2026-01-09')).toThrow('on or after')
  })
  it('exports loan details, exact INR amounts and escapes spreadsheet formulas and separators', () => {
    const loan = exampleLoanInput({ name: '=TEST("x"),\nloan' })
    const rows = monthlyLoanStatement(loan, '2026-02-10')
    const csv = statementText(loan, '2026-02-10', rows, ',')
    expect(csv).toContain(`"'=TEST(""x""),\nloan"`)
    expect(csv).toContain('"50,000"')
    expect(statementColumns).toEqual([
      'From', 'Opening overall amount', 'Additional principal', 'Interest accrued', 'Repayment', 'Closure amount',
    ])
    expect(statementValues(rows[0])).toEqual(['10 Jan 26', '50,000', '0', '500', '0', '50,500'])
    expect(csv).not.toContain('"Through"')
    expect(csv).toContain('"10 Jan 26"')
    expect(csv).toContain('"10 Feb 26"')
    const copy = statementText(loan, '2026-02-10', rows, '\t')
    expect(copy).toContain("Loan\t'=TEST(\"x\"), loan")
    expect(copy).toContain('Opening overall amount\tAdditional principal\tInterest accrued\tRepayment')
    expect(copy).not.toContain('Amount to close')
  })
  it('combines unpaid interest with principal in the next opening amount', () => {
    const rows = monthlyLoanStatement(exampleLoanInput(), '2026-03-10')
    expect(statementValues(rows[1])).toEqual(['10 Feb 26', '50,500', '0', '500', '0', '51,000'])
  })
  it('totals accrued interest and repayments without adding monthly balances together', () => {
    const loan = exampleLoanInput({ payments: [payment('p', '2026-02-10', 10000)] })
    const rows = monthlyLoanStatement(loan, '2026-03-10')
    expect(statementTotals(rows)).toEqual(['Total', '', '0', '905', '10,000', '40,905'])
    expect(statementText(loan, '2026-03-10', rows, ',')).toContain('"Total","","0","905","10,000","40,905"')
  })
})
