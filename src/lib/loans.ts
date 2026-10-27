import type { Loan, LoanAdvance, LoanInput } from '../types/loan'
import { isValidDate, todayLocal } from './ledger'
import { parseAmount } from './money'

export function parseWholeRupees(value: string): number {
  if (!value.trim()) throw new Error('Enter a positive rupee amount.')
  return parseAmount(value)
}

export function parseRate(value: string): number {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) throw new Error('Enter an annual rate from 0 to 1000%, with at most two decimals.')
  const [whole, fraction = ''] = value.trim().split('.')
  const rate = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  if (!Number.isSafeInteger(rate) || rate > 100000) throw new Error('Annual rate must be from 0 to 1000%.')
  return rate
}

function wholeAmount(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0 || value % 100 !== 0) {
    throw new Error('Loan amounts and payments must be positive whole rupees within the supported amount limit.')
  }
}

export function validateLoan(input: LoanInput, today = todayLocal()): LoanInput {
  const name = input.name.trim()
  const platform = input.platform.trim() || 'Personal'
  if (!name || name.length > 100 || platform.length > 100) throw new Error('Enter a loan name and group of at most 100 characters.')
  if (input.direction !== 'lent' && input.direction !== 'borrowed') throw new Error('Choose money lent or borrowed.')
  wholeAmount(input.principal_paise)
  if (!Number.isSafeInteger(input.annual_rate_bps) || input.annual_rate_bps < 0 || input.annual_rate_bps > 100000) {
    throw new Error('Annual rate must be from 0 to 1000%, with at most two decimals.')
  }
  if (!isValidDate(input.start_date) || input.start_date > today) throw new Error('Enter a valid loan date on or before today.')
  const advances = input.advances ?? []
  const advanceIds = new Set<string>()
  for (const advance of advances) {
    wholeAmount(advance.amount_paise)
    if (!advance.id || advanceIds.has(advance.id)) throw new Error('Duplicate or missing principal advance ID.')
    advanceIds.add(advance.id)
    if (!isValidDate(advance.date) || advance.date < input.start_date || advance.date > today) {
      throw new Error('Principal advances must be dated on or after the original loan date and not in the future.')
    }
  }
  for (const entries of [input.payments, input.commitments]) {
    const ids = new Set<string>()
    for (const entry of entries) {
      wholeAmount(entry.amount_paise)
      if (!entry.id || ids.has(entry.id)) throw new Error('Duplicate or missing payment/schedule ID.')
      ids.add(entry.id)
      if (!isValidDate(entry.date) || entry.date < input.start_date) throw new Error('Payments and due dates must be valid and on or after the loan date.')
    }
  }
  if (input.payments.some((payment) => payment.date > today)) {
    throw new Error('Actual payments cannot be future-dated. Choose today or an earlier payment date.')
  }
  for (const payment of input.payments) {
    const interest = payment.interest_override_paise
    if (interest !== undefined && (!Number.isSafeInteger(interest) || interest < 0
      || interest % 100 !== 0 || interest > payment.amount_paise)) {
      throw new Error('Manual interest must be whole rupees from zero to the total payment.')
    }
  }
  const validated = { ...input, name, platform, advances }
  calculateLoan(validated, today)
  return validated
}

function utc(value: string): number {
  return Date.parse(`${value}T00:00:00Z`)
}

export function loanAnniversary(start: string, offset: number): string {
  const date = new Date(utc(start))
  const day = date.getUTCDate()
  date.setUTCDate(1)
  date.setUTCMonth(date.getUTCMonth() + offset)
  const end = new Date(date.getTime())
  end.setUTCMonth(end.getUTCMonth() + 1)
  end.setUTCDate(0)
  date.setUTCDate(Math.min(day, end.getUTCDate()))
  if (date.getUTCFullYear() > 9999) return '9999-12-32'
  return date.toISOString().slice(0, 10)
}

export function completedLoanMonths(start: string, end: string): number {
  let months = (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12
    + Number(end.slice(5, 7)) - Number(start.slice(5, 7))
  if (loanAnniversary(start, months) > end) months -= 1
  return Math.max(0, months)
}

export interface PaymentAllocation {
  id: string
  date: string
  amount_paise: bigint
  principal_paise: bigint
  interest_paise: bigint
  remaining_paise: bigint
}

export function totalLoanPrincipal(loan: LoanInput): bigint {
  return BigInt(loan.principal_paise)
    + (loan.advances ?? []).reduce((total, advance) => total + BigInt(advance.amount_paise), 0n)
}

export function calculateLoan(loan: LoanInput, asOf: string) {
  if (!isValidDate(asOf)) throw new Error('Choose a valid calculation date.')
  let principal = asOf < loan.start_date ? 0n : BigInt(loan.principal_paise)
  let interest = 0n
  let interestPaid = 0n
  let principalPaid = 0n
  let rawInterest = 0n
  let postedRupees = 0n
  let month = 0
  let start = loan.start_date
  let end = loanAnniversary(loan.start_date, 1)
  let previous = loan.start_date
  const allocations: PaymentAllocation[] = []
  // Principal is in paise, rate in basis points, and a month has 30 units.
  const denominator = 100n * 10000n * 12n * 30n
  const advances: LoanAdvance[] = [...(loan.advances ?? [])].sort((a, b) => a.date.localeCompare(b.date))
  let advanceIndex = 0

  function position(date: string) {
    return date === end ? 30 : Math.min(30, Math.round((utc(date) - utc(start)) / 86400000))
  }
  function accrueTo(date: string) {
    const units = position(date) - position(previous)
    rawInterest += principal * BigInt(loan.annual_rate_bps) * BigInt(units)
    const roundedRupees = (rawInterest + denominator / 2n) / denominator
    interest += (roundedRupees - postedRupees) * 100n
    postedRupees = roundedRupees
    previous = date
  }
  function advance(date: string) {
    while (date >= end) {
      accrueTo(end)
      month += 1
      start = end
      end = loanAnniversary(loan.start_date, month + 1)
      previous = start
      rawInterest = 0n
      postedRupees = 0n
    }
    accrueTo(date)
  }

  function applyAdvancesThrough(date: string) {
    while (advanceIndex < advances.length && advances[advanceIndex].date <= date) {
      const item = advances[advanceIndex]
      advance(item.date)
      principal += BigInt(item.amount_paise)
      advanceIndex += 1
    }
  }

  if (asOf >= loan.start_date) {
    for (const payment of [...loan.payments].sort((a, b) => a.date.localeCompare(b.date))) {
      if (payment.date > asOf) continue
      applyAdvancesThrough(payment.date)
      advance(payment.date)
      const amount = BigInt(payment.amount_paise)
      if (amount > principal + interest) {
        throw new Error(`Payment on ${payment.date} exceeds the closing amount. Check this payment and any later repayments.`)
      }
      const toInterest = payment.interest_override_paise !== undefined
        ? BigInt(payment.interest_override_paise)
        : amount < interest ? amount : interest
      const toPrincipal = amount - toInterest
      if (toInterest > interest || toInterest < 0n || toPrincipal > principal || toPrincipal < 0n) {
        throw new Error(`Payment on ${payment.date}: the adjusted split exceeds accrued interest or outstanding principal.`)
      }
      interest -= toInterest
      principal -= toPrincipal
      interestPaid += toInterest
      principalPaid += toPrincipal
      allocations.push({
        id: payment.id, date: payment.date, amount_paise: amount,
        principal_paise: toPrincipal, interest_paise: toInterest,
        remaining_paise: principal + interest,
      })
    }
    applyAdvancesThrough(asOf)
    advance(asOf)
  }
  return {
    principal, interest, total: principal + interest, principalPaid, interestPaid,
    paid: principalPaid + interestPaid, allocations,
    started: asOf >= loan.start_date,
  }
}

export function commitmentStatus(loan: LoanInput, asOf: string) {
  const balance = calculateLoan(loan, asOf)
  let credit = balance.paid
  return [...loan.commitments].sort((a, b) => a.date.localeCompare(b.date)).map((entry) => {
    const amount = BigInt(entry.amount_paise)
    const applied = credit < amount ? credit : amount
    credit -= applied
    const remaining = balance.started && balance.total === 0n ? 0n : amount - applied
    return { ...entry, remaining, overdue: entry.date < asOf && remaining > 0n }
  })
}

export function cashFlowByMonth(loans: Loan[], asOf: string) {
  const buckets = new Map<string, { month: string; received: bigint; paid: bigint; expectedIn: bigint; expectedOut: bigint; interestIn: bigint; interestOut: bigint }>()
  function bucket(month: string) {
    let entry = buckets.get(month)
    if (!entry) {
      entry = { month, received: 0n, paid: 0n, expectedIn: 0n, expectedOut: 0n, interestIn: 0n, interestOut: 0n }
      buckets.set(month, entry)
    }
    return entry
  }
  for (const loan of loans) {
    for (const payment of calculateLoan(loan, asOf).allocations) {
      const entry = bucket(payment.date.slice(0, 7))
      if (loan.direction === 'lent') {
        entry.received += payment.amount_paise
        entry.interestIn += payment.interest_paise
      } else {
        entry.paid += payment.amount_paise
        entry.interestOut += payment.interest_paise
      }
    }
    for (const commitment of commitmentStatus(loan, asOf).filter((item) => item.date >= asOf && item.remaining > 0n)) {
      const entry = bucket(commitment.date.slice(0, 7))
      if (loan.direction === 'lent') entry.expectedIn += commitment.remaining
      else entry.expectedOut += commitment.remaining
    }
  }
  return [...buckets.values()].sort((a, b) => a.month.localeCompare(b.month))
}
