import { describe, expect, it } from 'vitest'
import { exampleTransaction } from '../test/fixtures'
import { transactionCsv } from './transactionCsv'

describe('transaction CSV', () => {
  it('exports dates, categories, types and exact ungrouped INR amounts in supplied order', () => {
    expect(transactionCsv([
      exampleTransaction({ category: 'Insurance', amount_paise: 12345678 }),
      exampleTransaction({ type: 'investment', category: 'SIP', amount_paise: 101 }),
    ])).toBe('"Date","Description","Category","Type","Amount (INR)"\r\n'
      + '"2026-10-25","Groceries","Insurance","expense","123456.78"\r\n'
      + '"2026-10-25","Groceries","SIP","investment","1.01"')
  })

  it('escapes commas, quotes, newlines, Unicode and spreadsheet formulas', () => {
    expect(transactionCsv([exampleTransaction({
      description: '=TEST("x"),\n₹', category: ' @formula',
    })])).toContain('"\'=TEST(""x""),\n₹","\' @formula"')
  })
})
