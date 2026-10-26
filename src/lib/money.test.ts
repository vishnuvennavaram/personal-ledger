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
    ['0.01', 1], ['1', 100], ['1.5', 150], [' 10.20 ', 1020],
    ['0001.09', 109], ['90071992547409.91', Number.MAX_SAFE_INTEGER],
  ])('converts %s exactly to %i paise', (input, expected) => {
    expect(parseAmount(input)).toBe(expected)
  })

  it.each(['', ' ', '0', '0.00', '-1', '+1', 'NaN', 'Infinity', '1e3', '.5', '1.', '1.001', '1,000', '1 2', '90071992547409.92', '9'.repeat(100)])(
    'rejects invalid or unsafe amount %s', (input) => {
      expect(() => parseAmount(input)).toThrow()
    },
  )

  it('round-trips the largest supported amount without floating-point rounding', () => {
    expect(amountForInput(Number.MAX_SAFE_INTEGER)).toBe('90071992547409.91')
    expect(parseAmount(amountForInput(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER)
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
