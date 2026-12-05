import { describe, expect, it } from 'vitest'
import { exampleTransaction } from '../test/fixtures'
import { parseCsv, previewCsvTransactions } from './transactionCsvImport'

describe('transaction CSV parsing', () => {
  it('handles a BOM, quoted commas, escaped quotes, and embedded newlines', () => {
    expect(parseCsv('\uFEFFDate,Description\r\n2026-03-01,"Cafe, ""special"""\r\n2026-03-02,"Line one\nLine two"')).toEqual([
      ['Date', 'Description'],
      ['2026-03-01', 'Cafe, "special"'],
      ['2026-03-02', 'Line one\nLine two'],
    ])
  })

  it('rejects malformed quoted fields', () => {
    expect(() => parseCsv('Date,Description\n2026-03-01,"missing end')).toThrow('unclosed quoted field')
    expect(() => parseCsv('Date,Description\n2026-03-01,not "quoted"')).toThrow('quote inside an unquoted field')
  })

  it('requires explicit dates and transaction types, and marks exact duplicates for skipping', () => {
    const existing = [exampleTransaction({
      transaction_date: '2026-03-01', type: 'expense', amount_paise: 12345,
      category: 'Food', description: 'Cafe, lunch',
    })]
    const rows = [
      ['2026-03-01', 'Cafe, lunch', 'Food', 'expense', '123.45'],
      ['04/05/2026', 'Salary', 'Salary', 'income', '1,23,456.78'],
      ['2026-03-03', 'Bank transfer', 'Other', 'credit', '10'],
      ['2026-03-04', 'Fund purchase', 'Investments', 'investment', '10'],
      ['2026-03-05', 'Invalid amount', 'Other', 'expense', '-5'],
    ]
    const columns = { date: 0, description: 1, category: 2, type: 3, amount: 4 }
    const preview = previewCsvTransactions(rows, columns, 'day-first', existing)

    expect(preview.map(({ status }) => status)).toEqual(['duplicate', 'ready', 'invalid', 'invalid', 'invalid'])
    expect(preview[1].input).toEqual({
      transaction_date: '2026-05-04', description: 'Salary', category: 'Salary',
      type: 'income', amount_paise: 12345678,
    })
    expect(preview[2].error).toContain('explicitly set')
    expect(preview[3].error).toContain('owning module')
    expect(preview[4].error).toContain('positive INR amount')
  })

  it('uses the selected month-first date format instead of guessing', () => {
    const rows = [['04/05/2026', 'Rent', 'Rent', 'expense', '100']]
    const columns = { date: 0, description: 1, category: 2, type: 3, amount: 4 }
    expect(previewCsvTransactions(rows, columns, 'month-first', []).at(0)?.input?.transaction_date)
      .toBe('2026-04-05')
  })
})
