import { describe, expect, it } from 'vitest'
import { exampleLoanInput, payment } from '../test/loanFixtures'
import { projectLoans } from './loanProjections'
import { calculateLoan, loanAnniversary } from './loans'

describe('loan projections', () => {
  it('projects monthly interest and total owed without compounding when no end date is agreed', () => {
    const loan = exampleLoanInput()
    const points = projectLoans([loan], '2026-02-10', '2027-02-10')
    expect(points).toHaveLength(14)
    expect(points[0]).toEqual({ date: '2026-01-10', interest: 0n, total: 5000000n })
    expect(points[1]).toEqual({ date: '2026-02-10', interest: 50000n, total: 5050000n })
    expect(points[2]).toEqual({ date: '2026-03-10', interest: 50000n, total: 5100000n })
    expect(points[13]).toEqual({ date: '2027-02-10', interest: 50000n, total: 5650000n })
  })

  it('retains assumed full payoff as funds and stops interest without changing actual records', () => {
    const loan = exampleLoanInput({ commitments: [payment('c', '2026-03-10', 50000)] })
    const points = projectLoans([loan], '2026-02-10', '2026-04-10')
    expect(points).toEqual([
      { date: '2026-01-10', interest: 0n, total: 5000000n },
      { date: '2026-02-10', interest: 50000n, total: 5050000n },
      { date: '2026-03-10', interest: 50000n, total: 5100000n },
      { date: '2026-04-10', interest: 0n, total: 5100000n },
    ])
    expect(loan.payments).toEqual([])
    expect(calculateLoan(loan, '2026-04-10').total).toBe(5150000n)
  })

  it('includes a midmonth payoff point, leaving other loans outstanding with nonnegative interest', () => {
    const loan = exampleLoanInput({ commitments: [payment('c', '2026-02-25', 1)] })
    const points = projectLoans([loan, exampleLoanInput({ annual_rate_bps: 0 })], '2026-02-10', '2026-04-10')
    expect(points.map((point) => point.date)).toEqual(['2026-01-10', '2026-02-10', '2026-02-25', '2026-03-10', '2026-04-10'])
    expect(points[2]).toMatchObject({ interest: 25000n, total: 10075000n })
    expect(points[3]).toMatchObject({ interest: 0n, total: 10075000n })
  })

  it('uses the final legacy installment date, not an earlier installment', () => {
    const loan = exampleLoanInput({ commitments: [
      payment('last', '2026-04-10', 10000), payment('first', '2026-03-10', 10000),
    ] })
    const points = projectLoans([loan], '2026-02-10', '2026-05-10')
    expect(points.find((point) => point.date === '2026-03-10')?.total).toBe(5100000n)
    expect(points.find((point) => point.date === '2026-04-10')).toMatchObject({ total: 5150000n, interest: 50000n })
    expect(points.find((point) => point.date === '2026-05-10')).toMatchObject({ total: 5150000n, interest: 0n })
  })

  it('does not assume overdue commitments were paid, but projects a commitment due today', () => {
    const overdue = exampleLoanInput({ commitments: [payment('c', '2026-02-09', 50000)] })
    expect(projectLoans([overdue], '2026-02-10', '2026-03-10').find((point) => point.date === '2026-03-10'))
      .toMatchObject({ total: 5100000n, interest: 50000n })
    const dueToday = exampleLoanInput({ commitments: [payment('c', '2026-02-10', 50000)] })
    expect(projectLoans([dueToday], '2026-02-10', '2026-03-10'))
      .toEqual([{ date: '2026-01-10', total: 5000000n, interest: 0n },
        { date: '2026-02-10', total: 5050000n, interest: 50000n },
        { date: '2026-03-10', total: 5050000n, interest: 0n }])
  })

  it('keeps received funds while other outstanding loans continue earning interest', () => {
    const closing = exampleLoanInput({ commitments: [payment('c', '2026-03-10', 51000)] })
    const points = projectLoans([closing, exampleLoanInput()], '2026-02-10', '2026-04-10')
    expect(points).toEqual([
      { date: '2026-01-10', interest: 0n, total: 10000000n },
      { date: '2026-02-10', interest: 100000n, total: 10100000n },
      { date: '2026-03-10', interest: 100000n, total: 10200000n },
      { date: '2026-04-10', interest: 50000n, total: 10250000n },
    ])
    expect(points[3].total - points[0].total).toBe(points.slice(1).reduce((sum, point) => sum + point.interest, 0n))
  })

  it('uses actual principal reductions, ignores future payments and borrowing', () => {
    const loan = exampleLoanInput({ payments: [
      payment('past', '2026-02-10', 10000), payment('future', '2026-04-10', 10000),
    ] })
    const points = projectLoans([loan, exampleLoanInput({ direction: 'borrowed' })], '2026-02-10', '2026-04-10')
    expect(points.map((point) => point.total)).toEqual([5000000n, 4050000n, 4090500n, 4131000n])
    expect(points.slice(2).map((point) => point.interest)).toEqual([40500n, 40500n])
  })

  it('includes a partial final period using the existing exact interest engine', () => {
    const loan = exampleLoanInput({ payments: [payment('p', '2026-01-25', 10250)] })
    const points = projectLoans([loan], '2026-02-28', '2026-04-05')
    expect(points.map((point) => point.date)).toEqual([
      '2026-01-10', '2026-01-25', '2026-02-10', '2026-02-28', '2026-03-28', '2026-04-05',
    ])
    expect(points.at(-1)?.total).toBe(calculateLoan(loan, '2026-04-05').total)
    expect(points.slice(4).reduce((sum, point) => sum + point.interest, 0n))
      .toBe(points[5].total - points[3].total)
  })

  it('keeps original month-end anchors and clamps a leap-day default', () => {
    expect(loanAnniversary('2028-02-29', 12)).toBe('2029-02-28')
    expect(projectLoans([], '2026-01-31', '2026-04-30').map((point) => point.date))
      .toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'])
  })

  it('shows zero for settled and zero-interest loans with no invented receipts', () => {
    const settled = exampleLoanInput({ annual_rate_bps: 0, payments: [payment('p', '2026-02-10', 50000)] })
    expect(projectLoans([settled], '2026-03-10', '2026-04-10')[1]).toMatchObject({ interest: 0n, total: 0n })
    expect(projectLoans([exampleLoanInput({ annual_rate_bps: 0 })], '2026-03-10', '2026-04-10')[1])
      .toMatchObject({ interest: 0n, total: 5000000n })
  })

  it.each(['', '2026-02-30', '2026-02-10', '2026-01-10'])('rejects invalid or nonfuture date %s', (until) => {
    expect(() => projectLoans([], '2026-02-10', until)).toThrow('Select a valid future date.')
  })
})
