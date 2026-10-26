import type { ChitInput } from '../types/chit'
import { isValidDate, todayLocal } from './ledger'
import { amountForInput, parseAmount } from './money'

export interface ChitScheduleRow {
  month: string
  amount_paise: number
}

function monthIndex(month: string) {
  const [year, number] = month.split('-').map(Number)
  return year * 12 + number - 1
}

export function chitMonths(start: string, count: number): string[] {
  if (!Number.isInteger(count) || count < 1 || count > 1200) {
    throw new Error('Enter a number of months between 1 and 1,200.')
  }
  if (!isValidDate(`${start}-01`)) throw new Error('Choose the first installment month.')
  return Array.from({ length: count }, (_, offset) => {
    const index = monthIndex(start) + offset
    const month = `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`
    if (!isValidDate(`${month}-01`)) throw new Error('The chit schedule exceeds the supported calendar range.')
    return month
  })
}

export function parseChitAmount(value: string): number {
  return /^0(?:\.0{1,2})?$/.test(value.trim()) ? 0 : parseAmount(value)
}

export function parseChitRows(text: string, count: number): { month: string; amount: string }[] {
  const lines = text.trim().split(/\r?\n/).filter((line) => line.trim())
  if (lines.length !== count) throw new Error(`Paste exactly ${count} rows, one per installment.`)
  const rows = lines.map((line, index) => {
    const cells = line.trim().split(/\t|\|/).map((cell) => cell.trim())
    if (cells.length !== 2 || !isValidDate(`${cells[0]}-01`)) {
      throw new Error(`Row ${index + 1}: use YYYY-MM | amount in rupees, without headers.`)
    }
    const amount = cells[1]
    if (amount.includes(',') && !/^(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d{1,2})?$/.test(amount)) {
      throw new Error(`Row ${index + 1}: use valid Indian or international comma grouping.`)
    }
    return { month: cells[0], amount: amountForInput(parseChitAmount(amount.replaceAll(',', ''))) }
  })
  const months = chitMonths(rows[0].month, count)
  if (rows.some((row, index) => row.month !== months[index])) {
    throw new Error('Imported months must be consecutive and in chronological order.')
  }
  return rows
}

export function chitNetPayout(gross: number, charges: number): number {
  if (!Number.isSafeInteger(gross) || gross <= 0) throw new Error('Enter a positive gross payout in paise.')
  if (!Number.isSafeInteger(charges) || charges < 0 || charges >= gross) {
    throw new Error('Closure charges must be zero or positive and less than the gross payout.')
  }

  return gross - charges
}

export function chitPaymentMonth(today = todayLocal()): string {
  if (!isValidDate(today)) throw new Error('Choose a valid chit payment summary date.')
  const month = today.slice(0, 7)
  return Number(today.slice(8)) <= 5 ? month : chitMonths(month, 2)[1]
}

export function chitPayoutForecast(chits: ChitInput[], today = todayLocal()) {
  if (!isValidDate(today)) throw new Error('Choose a valid chit payout forecast date.')
  return chitMonths(today.slice(0, 7), 3).map((month) => {
    const entries = chits.filter((chit) => chit.end_month === month)
    for (const chit of entries) validateChit(chit, today)
    return {
      month,
      entries,
      net_paise: entries.reduce((sum, chit) => sum + (chit.expected_payout_paise === undefined
        ? 0n : BigInt(chitNetPayout(chit.expected_payout_paise, chit.expected_charges_paise ?? 0))), 0n),
      missing: entries.filter((chit) => chit.expected_payout_paise === undefined).length,
    }
  }).filter((group) => group.entries.length > 0)
}

export function validateChit(input: ChitInput, today = todayLocal()): ChitInput {
  if (!isValidDate(today)) throw new Error('Choose a valid chit calculation date.')
  const name = input.name.trim()
  if (!name || name.length > 100) throw new Error('Enter a chit name of 1 to 100 characters.')
  if (!isValidDate(`${input.start_month}-01`) || !isValidDate(`${input.end_month}-01`)
    || input.end_month < input.start_month) {
    throw new Error('Choose valid start and end months, with the end on or after the start.')
  }
  if (monthIndex(input.end_month) - monthIndex(input.start_month) >= 1200) {
    throw new Error('A chit schedule cannot exceed 1,200 monthly installments.')
  }
  if (!Number.isSafeInteger(input.monthly_amount_paise) || input.monthly_amount_paise <= 0) {
    throw new Error('The estimated monthly installment must be a positive safe amount in paise.')
  }
  if (input.expected_charges_paise !== undefined
    && (!Number.isSafeInteger(input.expected_charges_paise) || input.expected_charges_paise < 0)) {
    throw new Error('Expected charges must be zero or a positive safe amount in paise.')
  }
  if (input.expected_payout_paise !== undefined) {
    chitNetPayout(input.expected_payout_paise, input.expected_charges_paise ?? 0)
  }
  const months = new Set<string>()
  for (const entry of input.overrides) {
    if (!isValidDate(`${entry.month}-01`) || entry.month < input.start_month
      || entry.month > input.end_month || months.has(entry.month)) {
      throw new Error('Each installment override must have a unique month within the chit schedule.')
    }
    if (!Number.isSafeInteger(entry.amount_paise) || entry.amount_paise < 0) {
      throw new Error('An installment override must be zero or a positive safe amount in paise.')
    }
    months.add(entry.month)
  }
  const ids = new Set<string>()
  let payoutTotal = 0n
  for (const payout of input.payouts) {
    if (!payout.id || ids.has(payout.id) || !isValidDate(payout.date)
      || payout.date < `${input.start_month}-01` || payout.date > today) {
      throw new Error('Each received payout needs a unique ID and a date between the chit start and today.')
    }
    if (!Number.isSafeInteger(payout.amount_paise) || payout.amount_paise <= 0) {
      throw new Error('Payouts must be positive safe amounts in paise.')
    }
    ids.add(payout.id)
    payoutTotal += BigInt(payout.amount_paise)
  }
  if (payoutTotal > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Combined payouts exceed the safe storage limit.')
  return { ...input, name }
}

export function chitSchedule(input: ChitInput, today = todayLocal()): ChitScheduleRow[] {
  const chit = validateChit(input, today)
  const overrides = new Map(chit.overrides.map((entry) => [entry.month, entry.amount_paise]))
  return Array.from({ length: monthIndex(chit.end_month) - monthIndex(chit.start_month) + 1 }, (_, offset) => {
    const index = monthIndex(chit.start_month) + offset
    const month = `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`
    return { month, amount_paise: overrides.get(month) ?? chit.monthly_amount_paise }
  })
}

export function chitMonthlyTotal(chits: ChitInput[], month: string): bigint {
  if (!isValidDate(`${month}-01`)) throw new Error('Choose a valid chit summary month.')
  return chits.reduce((sum, chit) => {
    validateChit(chit)
    if (month < chit.start_month || month > chit.end_month) return sum
    return sum + BigInt(chit.overrides.find((entry) => entry.month === month)?.amount_paise ?? chit.monthly_amount_paise)
  }, 0n)
}

export function chitEndDate(chit: ChitInput): string {
  const [year, month] = chit.end_month.split('-').map(Number)
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return `${chit.end_month}-${day}`
}

export function validateChitClosure(chit: ChitInput, date: string, amount: number, today = todayLocal(), earlyApproved = false) {
  validateChit(chit, today)
  if (!isValidDate(date) || date < `${chit.start_month}-01` || date > today) {
    throw new Error('Choose a closure date between the chit start and today.')
  }
  if (date < chitEndDate(chit) && !earlyApproved) {
    throw new Error('Closing before the end date requires explicit early-closure approval to stop remaining projections.')
  }
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error('Confirm a positive total payout in paise before closing.')
  }
  if (chit.payouts.some((payout) => payout.date > date)) {
    throw new Error('The closure date cannot be before a received payout.')
  }
}
