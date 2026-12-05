import type { Transaction, TransactionInput, TransactionType } from '../types/transaction'
import { isValidDate, validateInput } from './ledger'

export const MAX_TRANSACTION_IMPORT_ROWS = 1000
export type CsvDateFormat = 'iso' | 'day-first' | 'month-first'
export type CsvImportField = 'date' | 'description' | 'category' | 'type' | 'amount'

export interface CsvImportColumns {
  date: number
  description: number
  category: number
  type: number
  amount: number
}

export interface CsvImportPreviewRow {
  rowNumber: number
  status: 'ready' | 'duplicate' | 'invalid'
  input?: TransactionInput
  error?: string
}

export function parseCsv(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let closedQuote = false

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (quoted) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
          closedQuote = true
        }
      } else {
        field += character
      }
      continue
    }

    if (closedQuote && character !== ',' && character !== '\r' && character !== '\n' && character !== ' ') {
      throw new Error('CSV contains unexpected text after a quoted field.')
    }
    if (character === '"') {
      if (field.trim()) throw new Error('CSV contains a quote inside an unquoted field.')
      field = ''
      quoted = true
    } else if (character === ',') {
      row.push(field)
      field = ''
      closedQuote = false
    } else if (character === '\r' || character === '\n') {
      row.push(field)
      if (row.some((cell) => cell.trim())) rows.push(row)
      row = []
      field = ''
      closedQuote = false
      if (character === '\r' && source[index + 1] === '\n') index += 1
    } else {
      if (closedQuote && character === ' ') continue
      field += character
    }
  }

  if (quoted) throw new Error('CSV has an unclosed quoted field.')
  row.push(field)
  if (row.some((cell) => cell.trim())) rows.push(row)
  return rows
}

function parseDate(value: string, format: CsvDateFormat): string {
  const trimmed = value.trim()
  if (isValidDate(trimmed)) return trimmed
  if (format === 'iso') return ''
  const match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed)
  if (!match) return ''
  const [, first, second, year] = match
  const day = format === 'day-first' ? first : second
  const month = format === 'day-first' ? second : first
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  return isValidDate(date) ? date : ''
}

function parseAmount(value: string): number {
  const normalized = value.trim().replace(/^₹\s*/, '').replaceAll(',', '')
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
    throw new Error('Use a positive INR amount with up to two decimal places.')
  }
  const [rupees, paise = ''] = normalized.split('.')
  const significantRupees = rupees.replace(/^0+(?=\d)/, '')
  if (significantRupees.length > 14) throw new Error('Amount is too large to import safely.')
  const amount = BigInt(significantRupees) * 100n + BigInt(paise.padEnd(2, '0'))
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Amount is too large to import safely.')
  return Number(amount)
}

export function transactionImportKey(input: TransactionInput): string {
  return JSON.stringify([
    input.transaction_date,
    input.type,
    input.amount_paise,
    input.category.trim(),
    input.description.trim(),
  ])
}

function transactionType(value: string): TransactionType {
  const type = value.trim().toLocaleLowerCase()
  if (type !== 'income' && type !== 'expense') {
    throw new Error(type === 'investment'
      ? 'Investments must be recorded in their owning module; CSV import accepts income and expenses only.'
      : 'Type must be explicitly set to income or expense.')
  }
  return type
}

export function previewCsvTransactions(
  rows: string[][],
  columns: CsvImportColumns,
  dateFormat: CsvDateFormat,
  existing: Transaction[],
): CsvImportPreviewRow[] {
  const seen = new Set(existing.map(transactionImportKey))
  return rows.map((row, index) => {
    const rowNumber = index + 2
    try {
      const get = (column: number) => row[column]?.trim() ?? ''
      const date = parseDate(get(columns.date), dateFormat)
      if (!date) throw new Error('Date is invalid or does not match the selected date format.')
      const category = get(columns.category)
      if (!category) throw new Error('Category is required.')
      const input = validateInput({
        type: transactionType(get(columns.type)),
        amount_paise: parseAmount(get(columns.amount)),
        description: get(columns.description),
        category,
        transaction_date: date,
      })
      const key = transactionImportKey(input)
      if (seen.has(key)) return { rowNumber, status: 'duplicate' }
      seen.add(key)
      return { rowNumber, status: 'ready', input }
    } catch (reason) {
      return {
        rowNumber,
        status: 'invalid',
        error: reason instanceof Error ? reason.message : 'Row could not be imported.',
      }
    }
  })
}
