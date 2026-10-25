import { describe, expect, it } from 'vitest'
import { amountForInput, formatMoney, parseAmount } from './money'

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
