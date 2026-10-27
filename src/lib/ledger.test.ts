import { describe, expect, it } from 'vitest'
import { calculateSummary, filterTransactions, formatDate, isValidDate, sortTransactions, todayLocal, validateInput } from './ledger'
import { exampleInput, exampleTransaction } from '../test/fixtures'

describe('validation and local dates', () => {
  it('trims description and category', () => {
    expect(validateInput({ ...exampleInput, description: ' Groceries ', category: ' Food ' }))
      .toMatchObject({ description: 'Groceries', category: 'Food' })
  })

  it.each(['', '   '])('defaults a blank category %j to Other', (category) => {
    expect(validateInput({ ...exampleInput, category }).category).toBe('Other')
  })

  it.each([
    { amount_paise: 0 }, { amount_paise: -1 }, { amount_paise: 1.1 },
    { amount_paise: Number.MAX_SAFE_INTEGER + 1 }, { amount_paise: NaN },
    { description: ' ' }, { description: 'x'.repeat(201) },
    { category: 'x'.repeat(51) }, { transaction_date: '2026-02-30' },
  ])('rejects invalid transaction values %o', (overrides) => {
    expect(() => validateInput({ ...exampleInput, ...overrides })).toThrow()
  })

  it('allows zero only for a linked credit-card payment', () => {
    expect(validateInput({
      ...exampleInput, amount_paise: 0, card_payment_id: 'payment',
    })).toMatchObject({ amount_paise: 0, card_payment_id: 'payment' })
    expect(() => validateInput({ ...exampleInput, amount_paise: 0 })).toThrow('linked credit-card payment')
  })

  it('allows monthly recurrence only for income with a valid end date on or after the start', () => {
    expect(validateInput({ ...exampleInput, type: 'income', recurrence_end_date: '2027-10-25' }))
      .toMatchObject({ recurrence_end_date: '2027-10-25' })
    expect(() => validateInput({ ...exampleInput, type: 'expense', recurrence_end_date: '2027-10-25' }))
      .toThrow('only available for income')
    expect(() => validateInput({ ...exampleInput, type: 'income', recurrence_end_date: '2026-09-30' })).toThrow('on or after')
    expect(() => validateInput({ ...exampleInput, type: 'income', recurrence_end_date: '2026-02-30' })).toThrow('valid')
  })

  it.each(['2026-02-29', '2026-13-01', '2026-00-01', '2026-04-31', '2026-1-01', '', '0999-01-01'])(
    'rejects invalid date %s', (date) => expect(isValidDate(date)).toBe(false),
  )

  it.each(['2024-02-29', '2026-12-31', '1000-01-01', '9999-12-31'])(
    'accepts date %s', (date) => expect(isValidDate(date)).toBe(true),
  )

  it('uses local calendar components instead of UTC to determine today', () => {
    const date = new Date(2026, 9, 1, 0, 5)
    expect(todayLocal(date)).toBe('2026-10-01')
  })

  it('displays a date-only value without shifting its calendar day', () => {
    expect(formatDate('2026-10-25')).toBe('25 Oct 2026')
    expect(formatDate('2011-12-30')).toBe('30 Dec 2011')
  })
})

describe('totals, sorting, and filters', () => {
  const transactions = [
    exampleTransaction({ id: 'salary', type: 'income', amount_paise: 1000000, transaction_date: '2026-10-01', category: 'Salary' }),
    exampleTransaction({ id: 'expense', amount_paise: 25050, transaction_date: '2026-10-31' }),
    exampleTransaction({ id: 'previous', amount_paise: 10000, transaction_date: '2026-09-30' }),
    exampleTransaction({ id: 'next', type: 'income', amount_paise: 50000, transaction_date: '2026-11-01' }),
    exampleTransaction({ id: 'sip', type: 'investment', amount_paise: 100000, transaction_date: '2026-10-15' }),
  ]

  it('calculates all-record balance separately from monthly income and expenses', () => {
    expect(calculateSummary(transactions, '2026-10')).toEqual({ balance: 1014950n, income: 1000000n, expenses: 25050n })
    expect(calculateSummary([], '2026-10')).toEqual({ balance: 0n, income: 0n, expenses: 0n })
    expect(calculateSummary(transactions, '2025-01')).toEqual({ balance: 1014950n, income: 0n, expenses: 0n })
    expect(filterTransactions(transactions, { startMonth: '2026-10', endMonth: '2026-10', type: 'investment', category: '' }).map((item) => item.id)).toEqual(['sip'])
  })

  it('does not lose precision when aggregate totals exceed the safe integer limit', () => {
    const large = exampleTransaction({ type: 'income', amount_paise: Number.MAX_SAFE_INTEGER })
    expect(calculateSummary([large, large], '2026-10').income).toBe(18014398509481982n)
  })

  it('retains exact paise and negative balances', () => {
    expect(calculateSummary([
      exampleTransaction({ type: 'income', amount_paise: 10 }),
      exampleTransaction({ amount_paise: 20 }),
    ], '2026-10').balance).toBe(-10n)
  })

  it('combines month, type, and category filters without mutating records', () => {
    const filtered = filterTransactions(transactions, { startMonth: '2026-10', endMonth: '2026-10', type: 'expense', category: 'Food & groceries' })
    expect(filtered.map((item) => item.id)).toEqual(['expense'])
    expect(transactions[0].id).toBe('salary')
    expect(filterTransactions(transactions, { startMonth: '', endMonth: '', type: '', category: '' })).toHaveLength(5)
  })

  it('sorts by transaction date, then creation timestamp, without mutating the source', () => {
    expect(sortTransactions(transactions).map((item) => item.id)).toEqual(['next', 'expense', 'sip', 'salary', 'previous'])
    const sameDay = [
      exampleTransaction({ id: 'older', created_at: '2026-10-25T01:00:00Z' }),
      exampleTransaction({ id: 'newer', created_at: '2026-10-25T12:00:00Z' }),
    ]
    expect(sortTransactions(sameDay)[0].id).toBe('newer')
    expect(sameDay[0].id).toBe('older')
  })
})
