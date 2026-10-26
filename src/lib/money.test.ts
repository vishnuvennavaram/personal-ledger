import { describe, expect, it } from 'vitest'
import { amountForInput, formatCompactMoney, formatCompactRupees, formatLoanMoney, formatMoney, parseAmount } from './money'

describe('whole-rupee loan display', () => {
  it.each([
    [0n, '\u20b90'], [5000000n, '\u20b950,000'], [123456700n, '\u20b912,34,567'],
  ])('formats %s paise without decimals', (amount, expected) => {
    expect(formatLoanMoney(amount)).toBe(expected)
  })
  it('preserves paise display in regular expenses', () => {
    expect(formatMoney(12345n)).toBe('\u20b9123.45')
  })
})

describe('compact graph amounts', () => {
  it.each([
    [0n, '0'], [5000000n, '50k'], [20000000n, '2L'],
    [12500000n, '1.25L'], [1000000000n, '1Cr'],
    [-5000000n, '-50k'], [12345n, '123.45'],
  ])('formats %s paise as %s', (amount, expected) => {
    expect(formatCompactMoney(amount)).toBe(expected)
  })

  describe('compact rounded rupee amounts', () => {
    it.each([
      [12345n, '₹123'], [99999n, '₹1,000'], [5000000n, '₹50K'],
      [12500000n, '₹1.3L'], [20000000n, '₹2L'], [12345678900n, '₹12.3Cr'],
      [-5000000n, '-₹50K'],
    ])('formats %s paise as %s', (amount, expected) => {
      expect(formatCompactRupees(amount)).toBe(expected)
    })
  })
})

describe('money input', () => {
  it.each([
    ['1', 100], ['1.5', 200], ['1.49', 100], [' 10.20 ', 1000],
    ['0001.09', 100], ['65,000', 6500000], ['12,34,567.49', 123456700],
    ['1,234,567.50', 123456800],
  ])('converts %s to rounded whole rupees in paise', (input, expected) => {
    expect(parseAmount(input)).toBe(expected)
  })

  it.each(['', ' ', '0', '0.00', '-1', '+1', 'NaN', 'Infinity', '1e3', '.5', '1.', '1,00', '1 2', '9'.repeat(100)])(
    'rejects invalid or unsafe amount %s', (input) => {
      expect(() => parseAmount(input)).toThrow()
    },
  )

  it('allows zero and enforces a caller-specified rupee cap', () => {
    expect(parseAmount('0', { allowZero: true })).toBe(0)
    expect(parseAmount('5,00,000.49', { maxRupees: 500000 })).toBe(50000000)
    expect(() => parseAmount('5,00,000.50', { maxRupees: 500000 })).toThrow('₹5,00,000')
  })

  it('round-trips the largest supported whole-rupee amount safely', () => {
    const largestWholeRupees = Math.floor(Number.MAX_SAFE_INTEGER / 100) * 100
    expect(parseAmount(amountForInput(largestWholeRupees))).toBe(largestWholeRupees)
  })
})

describe('rupee formatting', () => {
  it.each([
    [0n, '\u20b90.00'],
    [1n, '\u20b90.01'],
    [-1n, '-\u20b90.01'],
    [123456789n, '\u20b912,34,567.89'],
    [-123456789n, '-\u20b912,34,567.89'],
    [9007199254740991n, '\u20b99,00,71,99,25,47,409.91'],
    [18014398509481982n, '\u20b918,01,43,98,50,94,819.82'],
  ])('formats %s paise exactly', (value, expected) => {
    expect(formatMoney(value)).toBe(expected)
  })
})
